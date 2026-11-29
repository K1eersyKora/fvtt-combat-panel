function resources() {
    return { geometries: new Set(), materials: new Set(), textures: new Set() };
}

function addMaterial(bag, material) {
    if (Array.isArray(material)) { for (const m of material) addMaterial(bag, m); return; }
    if (!material?.isMaterial || bag.materials.has(material)) return;
    bag.materials.add(material);
    for (const value of Object.values(material)) if (value?.isTexture) bag.textures.add(value);
    for (const uniform of Object.values(material.uniforms ?? {})) {
        const values = Array.isArray(uniform?.value) ? uniform.value : [uniform?.value];
        for (const value of values) if (value?.isTexture) bag.textures.add(value);
    }
}

function addTree(bag, root) {
    root?.traverse?.(n => {
        if (n.geometry) bag.geometries.add(n.geometry);
        addMaterial(bag, n.material);
        addMaterial(bag, n.customDepthMaterial);
        addMaterial(bag, n.customDistanceMaterial);
        if (n.skeleton?.boneTexture) bag.textures.add(n.skeleton.boneTexture);
    });
}

function addModel(bag, entry) {
    for (const scene of new Set([entry?.model, ...(entry?.object?.scenes ?? [])])) addTree(bag, scene);
    for (const asset of entry?.object?.parser?.associations?.keys() ?? []) {
        if (asset.isTexture) bag.textures.add(asset);
        if (asset.isMaterial) addMaterial(bag, asset);
    }
}

export function installCache(engine, register, registerSave, maxInactiveScenes) {
    const { helpers, THREE } = engine;
    const meta = new Map(), loading = new Map(), cloneMaterials = new WeakSet(), retireMaterials = new Set();
    const retireGeometry = new Set(), retirePasses = new Set(), retireShadows = new Set();
    const cachedGeometry = new WeakSet(), cachedEntries = new WeakSet();
    const pinned = new Set([engine.CONFIG.models.targetIndicator, engine.CONFIG.models.effect]);
    let pending = 0, active = null, ready = false, timer = null, dirty = false;
    let inactive = [];
    const totals = { evictions: 0, disposedGeometries: 0, disposedMaterials: 0, disposedTextures: 0, disposedTargets: 0 };

    function schedule() {
        dirty = true;
        if (!timer && ready && !pending) timer = setTimeout(() => { timer = null; sweep(); }, 0);
    }
    function track(value) {
        if (!value?.then) return value;
        pending++;
        return Promise.resolve(value).finally(() => { pending--; if (dirty) schedule(); });
    }
    function references() {
        const refs = new Map(loading);
        function add(key) { if (key) refs.set(key, (refs.get(key) ?? 0) + 1); }
        pinned.forEach(add);
        for (const doc of [...(canvas.scene?.tiles ?? []), ...(canvas.scene?.tokens ?? [])]) add(doc.flags["levels-3d-preview"]?.model3d);
        for (const group of [engine.tiles, engine.tokens, engine.loadingTiles, engine.loadingTokens])
            for (const entity of Object.values(group ?? {})) add(entity?.gtflPath);
        for (const key of Object.keys(helpers._loading)) add(key);
        return refs;
    }
    function remember(key, scene, lastAccess) {
        if (!key) return;
        const prior = meta.get(key);
        if (!prior || lastAccess >= prior.lastAccess) meta.set(key, { scene, lastAccess });
        const entry = helpers.modelCache[key];
        if (entry && !cachedEntries.has(entry)) {
            cachedEntries.add(entry);
            entry.model?.traverse?.(n => { if (n.geometry) cachedGeometry.add(n.geometry); });
        }
    }
    function collectClones(root) {
        root?.traverse(n => {
            for (const m of [n.material, n.customDepthMaterial, n.customDistanceMaterial].flat())
                if (m && cloneMaterials.has(m)) retireMaterials.add(m);
            if ([n.material].flat().some(m => m && cloneMaterials.has(m))) {
                if (n.customDepthMaterial) retireMaterials.add(n.customDepthMaterial);
                if (n.customDistanceMaterial) retireMaterials.add(n.customDistanceMaterial);
            }
        });
    }
    function sweep() {
        if (!ready || pending || loading.size || !canvas.ready || active !== canvas.scene?.id || !dirty) return;
        dirty = false;
        const refs = references(), expired = [], live = resources(), dead = resources(), liveObjects = new Set();
        for (const [key, entry] of Object.entries(helpers.modelCache)) {
            const record = meta.get(key);
            if (record && !refs.get(key) && record.scene !== active && !inactive.includes(record.scene)) expired.push([key, entry]);
            else {
                addModel(live, entry);
                if (entry?.object) liveObjects.add(entry.object);
            }
        }
        addTree(live, engine.scene);
        const liveShadowTargets = new Set();
        engine.scene.traverse(n => {
            if (n.shadow?.map) liveShadowTargets.add(n.shadow.map);
            if (n.shadow?.mapPass) liveShadowTargets.add(n.shadow.mapPass);
        });
        for (const target of retireShadows) if (!liveShadowTargets.has(target)) {
            target.dispose();
            totals.disposedTargets++;
        }
        retireShadows.clear();
        // The r132 composer retains the outgoing outline passes (and their
        // renderScene). It also appends the same UberPass on every scene build.
        const keepPasses = new Set([engine.outline?.controlledOutline, engine.outline?.hoveredOutline, engine.aaShader, engine.bokeh, engine.pixelPass]);
        for (const p of retirePasses) if (!keepPasses.has(p)) {
            engine.composer.removePass(p);
            // FullScreenQuad's triangle is shared by all passes in this build.
            // Dispose only the outgoing pass's own targets and materials.
            for (const v of new Set(Object.values(p))) {
                if (v?.isWebGLRenderTarget) { v.dispose(); totals.disposedTargets++; }
                else if (v?.isMaterial) retireMaterials.add(v);
            }
            p.areaTexture?.dispose();
            p.searchTexture?.dispose();
        }
        retirePasses.clear();
        const passes = engine.composer.passes;
        if (engine.uberPass && passes.includes(engine.uberPass)) while (passes.indexOf(engine.uberPass) !== passes.lastIndexOf(engine.uberPass)) engine.composer.removePass(engine.uberPass);
        for (const group of [engine.models, helpers.baseCache, engine.tiles, engine.tokens, engine.loadingTiles, engine.loadingTokens])
            for (const obj of Object.values(group ?? {})) {
                addTree(live, obj?.mesh ?? obj?.model ?? obj);
                if (obj?._animationModelReference?.object) liveObjects.add(obj._animationModelReference.object);
            }
        for (const group of [helpers.textureCache, helpers.materialCache, helpers.envCache, engine.fogExploration, engine.textures]) {
            for (const value of Object.values(group ?? {})) {
                if (value?.isTexture) live.textures.add(value);
                if (value?.texture?.isTexture) live.textures.add(value.texture);
                addMaterial(live, value);
            }
        }
        for (const tex of [engine.scene.background, engine.scene.environment, engine.scene.userData.envRt?.texture])
            if (tex?.isTexture) live.textures.add(tex);
        for (const [key, entry] of expired) {
            if (entry?.object && liveObjects.has(entry.object)) continue;
            addModel(dead, entry);
            const parser = entry?.object?.parser;
            if (parser) {
                parser.cache?.removeAll();
                parser.associations?.clear();
                // The GLTF parser owns promises for accessors and the binary
                // extension owns the GLB body. Dropping the parser releases both.
                delete entry.object.parser;
            }
            THREE.Cache.remove(key);
            THREE.Cache.remove(new URL(key, document.baseURI).href);
            delete helpers.modelCache[key];
            meta.delete(key);
            totals.evictions++;
        }
        for (const m of retireMaterials) dead.materials.add(m);
        retireMaterials.clear();
        for (const g of retireGeometry) dead.geometries.add(g);
        retireGeometry.clear();
        for (const g of dead.geometries) if (!live.geometries.has(g)) {
            cachedGeometry.delete(g);
            g.disposeBoundsTree?.();
            g.dispose();
            totals.disposedGeometries++;
        }
        for (const m of dead.materials) if (!live.materials.has(m)) {
            delete engine.materialProgramCache[m.uuid];
            m.dispose();
            totals.disposedMaterials++;
        }
        const images = new Set(), liveImages = new Set([...live.textures].map(t => t.image));
        for (const t of dead.textures) if (!live.textures.has(t)) {
            if (t.image) images.add(t.image);
            t.dispose();
            totals.disposedTextures++;
        }
        // Only embedded GLB images have unique, revoked blob URLs. External
        // image files can have consumers outside of the model-cache graph.
        const embedded = new Set(), external = new Set();
        for (const [key, image] of Object.entries(THREE.Cache.files)) if (images.has(image) && !liveImages.has(image)) {
            if (key.startsWith("blob:")) { THREE.Cache.remove(key); embedded.add(image); }
            else external.add(image);
        }
        for (const image of embedded) if (!external.has(image)) image.close?.();
    }
    register("helpers.getModel", async function(next, key, ...args) {
        const scene = canvas.scene?.id;
        const lastAccess = performance.now();
        loading.set(key, (loading.get(key) ?? 0) + 1);
        try { return await next(key, ...args); }
        finally {
            const count = loading.get(key) - 1;
            if (count) loading.set(key, count); else loading.delete(key);
            if (helpers.modelCache[key]) remember(key, scene, lastAccess);
            if (dirty || scene !== canvas.scene?.id) schedule();
        }
    });
    register("helpers.getClone", function(next, key, ...args) {
        if (!loading.has(key)) remember(key, canvas.scene?.id, performance.now());
        return next(key, ...args);
    });
    register("THREE.BufferGeometry.prototype.dispose", function(next, ...args) {
        if (!cachedGeometry.has(this)) return next(...args);
    }, "MIXED");
    register("CONFIG.entityClass.Tile3D.prototype.destroy", function(next, ...args) {
        collectClones(this.mesh);
        if (this.controlledBox?.material) retireMaterials.add(this.controlledBox.material);
        if (this.controlledBox?.geometry) retireGeometry.add(this.controlledBox.geometry);
        dirty = true;
        return track(next(...args));
    });
    for (const cls of ["Token3D", "Tile3D"]) register("CONFIG.entityClass." + cls + ".prototype.load", function(next, ...args) {
        const scene = canvas.scene;
        return track(Promise.resolve(next(...args)).finally(() => {
            if (this._destroyed || scene !== canvas.scene) {
                collectClones(this.mesh);
                schedule();
            }
        }));
    });
    register("CONFIG.entityClass.Token3D.prototype.destroy", function(next, ...args) {
        collectClones(this.mesh);
        const result = next(...args);
        schedule();
        return result;
    });
    register("clear3Dscene", function(next, ...args) {
        ready = false;
        collectClones(engine.scene);
        for (const pass of [engine.outline?.controlledOutline, engine.outline?.hoveredOutline, engine.aaShader, engine.bokeh, engine.pixelPass])
            if (pass) retirePasses.add(pass);
        for (const wall of Object.values(engine.walls ?? {})) {
            if (wall?.wallMesh?.geometry) retireGeometry.add(wall.wallMesh.geometry);
            if (wall?.controlIcon?.geometry) retireGeometry.add(wall.controlIcon.geometry);
        }
        engine.scene.traverse(n => {
            if (n.shadow?.map) retireShadows.add(n.shadow.map);
            if (n.shadow?.mapPass) retireShadows.add(n.shadow.mapPass);
        });
        const result = next(...args);
        engine.renderer.renderLists.dispose();
        const im = engine.interactionManager;
        if (im) {
            im._hoverobj = [];
            im._sightCollisions = {};
            im.currentHover = im._mouseHoverIntersect = im.eventData = im.prevEventData = im._draggable = null;
        }
        dirty = true;
        return result;
    });
    // Canvas 8's WRAPPER discards the native save promise. A MIXED wrapper
    // runs inside it, where the Foundry queue's actual promise is observable.
    registerSave(
        function(next, ...args) { return track(next(...args)); }, "MIXED");
    Hooks.on("canvasTearDown", () => { ready = false; dirty = true; });
    function sceneReady() {
        const id = canvas.scene?.id;
        if (id !== active) {
            inactive = inactive.filter(scene => scene !== id);
            if (active) inactive.unshift(active);
            inactive = inactive.slice(0, maxInactiveScenes());
            active = id;
        }
        ready = true;
        schedule();
    }
    Hooks.on("3DCanvasSceneReady", sceneReady);
    Hooks.on("canvasReady", () => { if (!engine._active) sceneReady(); else if (ready) schedule(); });
    return {
        clone(material) { for (const m of [material].flat()) if (m) cloneMaterials.add(m); },
        stats() {
            const refs = references();
            return { modelCacheSize: Object.keys(helpers.modelCache).length, ...totals, activeScene: active, retainedInactiveScenes: [...inactive],
                pendingOperations: pending, entries: Object.keys(helpers.modelCache).map(key => ({ key, ...meta.get(key), refCount: refs.get(key) ?? 0 })) };
        },
    };
}
