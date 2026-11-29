export function installFog(engine, stats, register, wrap, saveExploration, diagnose) {
    const states = new WeakMap();
    const explorationReads = new Set();
    const blankURL = foundry.utils.getRoute("modules/levels-3d-preview/assets/blankTex.jpg");
    const live = state => state && !state.retired && state.scene === canvas.scene;
    const drawable = fog => {
        const sprite = canvas.fog?.sprite, mask = canvas.masks?.vision?.vision;
        return sprite && !sprite.destroyed && mask && !mask.destroyed && fog.pixiRenderTexture?.baseTexture?.valid;
    };
    const frame = () => new Promise(requestAnimationFrame);
    register("foundry.canvas.TextureExtractor.prototype.extract",async function(next,...args) {
        if (this !== canvas.fog?.extractor) return next(...args);
        const read = next(...args);
        explorationReads.add(read);
        try { return await read; }
        finally { explorationReads.delete(read); }
    },"WRAPPER");
    if (saveExploration) register("foundry.canvas.perception.FogManager.prototype.clear",async function(next,...args) {
        // Core clear awaits save before destroying its WebGL fence. Canvas 8's
        // save wrapper returns void. Drain the real Foundry queue; the save in
        // clear then observes _updated=false unless fresh exploration arrived.
        if (engine._active && this === canvas.fog) await saveExploration.call(this);
        if (explorationReads.size) await Promise.allSettled(explorationReads);
        return next(...args);
    },"WRAPPER");
    function retire(fog) {
        const state = states.get(fog);
        if (state) state.retired = true;
    }
    register("foundry.canvas.Canvas.prototype.tearDown",async function(next,...args) {
        const fog = engine.fogExploration, state = states.get(fog);
        if (state) {
            retire(fog);
            if (state.readbacks.size) await Promise.allSettled(state.readbacks);
        }
        return next(...args);
    },"WRAPPER");
    Hooks.on("canvasTearDown", () => retire(engine.fogExploration));
    Hooks.on("3DCanvasToggleMode", active => { if (!active) retire(engine.fogExploration); });
    // The synchronous Canvas 8 raycaster normally replaces one eighth of a
    // cached polygon per refresh. Door changes invalidate all eight sectors.
    let pendingDoor;
    Hooks.on("updateWall",(wall,change) => {
        if (!("ds" in change) || !wall.door || wall.parent !== canvas.scene || !engine._active || !engine.object3dSight) return;
        const scene = canvas.scene;
        if (pendingDoor === scene) return;
        pendingDoor = scene;
        requestAnimationFrame(() => {
            if (pendingDoor !== scene) return;
            pendingDoor = null;
            if (!canvas.ready || canvas.scene !== scene || !engine._active) return;
            for (const source of canvas.effects.visionSources.values()) delete source._polygon3DCache;
            canvas.perception.update({initializeVision:true,refreshVision:true});
        });
    });
    wrap("dispose", function(next, ...args) {
        const state = states.get(this), texture = state?.texture;
        if (texture && texture !== this.fogTexture) texture.dispose();
        retire(this);
        if (!state?.readbacks.size) return next(...args);
        // Canvas 8 also destroys Fog directly on an in-place 3D scene rebuild.
        // The extractor's WebGL fence must finish before the PIXI target dies.
        const target = this.pixiRenderTexture;
        this.pixiRenderTexture = null;
        try { return next(...args); }
        finally {
            this.pixiRenderTexture = target;
            Promise.allSettled(state.readbacks).then(()=>target?.destroy(true));
        }
    });
    wrap("init", async function(next, ...args) {
        const state = { scene: canvas.scene, dirty: new Set(), readbacks:new Set(), request: 0 };
        states.set(this, state);
        // The engine captures updateTexture in the constructor, then invokes
        // this alias for sightRefresh. Direct API refreshes keep their timing.
        const flush = async () => {
            while (live(state) && (!this._ready || !drawable(this))) await frame();
            const batch = state.batch;
            state.batch = null;
            try {
                if (live(state)) {
                    stats.sightFlushes++;
                    await this.updateTexture(true);
                }
                batch.resolve();
            } catch (error) { if (live(state)) diagnose("fog refresh", error); batch.resolve(); }
            finally {
                state.running = false;
                if (state.batch) schedule();
            }
        };
        const schedule = () => {
            if (state.running) return;
            state.running = true;
            requestAnimationFrame(flush);
        };
        this.debouncedUpdate = () => {
            if (!live(state)) return;
            stats.sightRequests++;
            state.batch ??= Promise.withResolvers();
            schedule();
            return state.batch.promise;
        };
        try { return await next(...args); }
        catch (error) { if (live(state)) throw error; }
        finally {
            if (!live(state)) { this.fogTexture?.dispose(); this.blank?.dispose(); }
        }
    });
    wrap("generateTexture", async function(next, ...args) {
        const state = states.get(this);
        if (!state) return next(...args);
        while (live(state) && !drawable(this)) await frame();
        if (!live(state)) return this._sharedContext ? this.blank : blankURL;
        const work = Promise.resolve(next(...args));
        state.readbacks.add(work);
        try { return await work; }
        catch (error) {
            if (live(state)) throw error;
            return this._sharedContext ? this.blank : blankURL;
        } finally { state.readbacks.delete(work); }
    });
    wrap("updateTexture", async function(next, ...args) {
        const state = states.get(this);
        if (!state) return next(...args);
        if (!live(state)) return;
        if (!this._ready || !drawable(this)) { this.debouncedUpdate(true); return; }
        if (this._sharedContext) return next(...args);
        if (!args[0] && !this.needsUpdate) return;
        this.needsUpdate = false;
        const request = ++state.request;
        const active = () => live(state) && request === state.request;
        // Keep the native extractor, resolution, WebP encoder and browser
        // decoder. Reuse GPU storage and avoid decoding identical bytes twice.
        if (game.user.isGM && !canvas.effects?.visionSources?.size) {
            if (!state.texture && this.fogTexture !== this.blank) state.texture = this.fogTexture;
            this.fogTexture = this.blank;
        }
        else {
            const url = await this.generateTexture();
            if (!active() || !url) return;
            if (!state.texture || state.url !== url) {
                let image;
                try { image = await new engine.THREE.ImageLoader().loadAsync(url); }
                catch (error) {
                    if (!active()) return;
                    throw new Error("Could not decode the active scene's fog texture", { cause:error });
                }
                if (!active()) return;
                state.texture ??= this.fogTexture && this.fogTexture !== this.blank ? this.fogTexture : new engine.THREE.Texture();
                state.texture.image = image;
                state.texture.needsUpdate = true;
                state.url = url;
                stats.fogDecodes++;
            } else stats.fogReuses++;
            this.fogTexture = state.texture;
        }
        this.fogTexture.minFilter = engine.THREE.NearestFilter;
        this.fogTexture.flipY = false;
        this.updateShaders();
    });
    const keys = ["fogTexture", "fogOverlay", "useOverlay", "overlayRepeat", "sceneDimensions", "sceneOrigin"];
    wrap("updateShaders", function(next, ...args) {
        const state = states.get(this);
        if (!state) return next(...args);
        if (!live(state) || !this._ready) return;
        const start = performance.now();
        if (!engine.materialProgramCache) return next(...args);
        if (state.proxy !== engine.materialProgramCache) {
            state.cache = engine.materialProgramCache;
            state.proxy = new Proxy(state.cache, {
                set(target, key, value) {
                    target[key] = value;
                    state.dirty.add(value);
                    return true;
                },
            });
            engine.materialProgramCache = state.proxy;
            state.uniforms = null;
        }
        if (!state.uniforms) {
            state.uniforms = Object.fromEntries(keys.map(key => [key,{value:null}]));
            for (const material of Object.values(state.cache)) state.dirty.add(material);
        }
        const shared = state.uniforms;
        shared.fogTexture.value = this.fogTexture;
        shared.fogOverlay.value = this._overlay;
        shared.useOverlay.value = !!this._overlay;
        shared.overlayRepeat.value = this.overlayRepeat;
        shared.sceneDimensions.value = this.sceneDimensions;
        shared.sceneOrigin.value = this.sceneOrigin;
        function bind(material) {
            if (!material?.uniforms) return;
            Object.assign(material.uniforms, shared);
        }
        for (const material of state.dirty) bind(material);
        state.dirty.clear();
        for (const child of (engine.particleSystem?.system?.children ?? [])) {
            if (child.material?.uniforms?.fogTexture !== shared.fogTexture) bind(child.material);
        }
        stats.shaderCalls++;
        stats.shaderMs += performance.now() - start;
    });
}
