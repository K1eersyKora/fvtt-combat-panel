import { instanceRenderBox } from "./batches.js";
import { outlineVolumes } from "./spatial.js";

// With the unmodified r132 OutlinePass the depth target is fully cleared
// before renderer.render. Limit only the subsequent draw, in physical pixels.
export function installOutline(T, pass, stats) {
    if (!pass || pass.__fvttTurboOutline || typeof pass.render !== "function" ||
        !pass.renderTargetDepthBuffer || !pass.fsQuad || !pass._visibilityCache ||
        !pass.separableBlurMaterial2?.uniforms?.kernelRadius) return;
    const original = pass.render;
    const box = new T.Box3(), world = new T.Box3(), view = new T.Matrix4();
    const crop = new T.Matrix4(), clip = new T.Vector4(), frustum = new T.Frustum();
    const rect = new T.Vector4(), postRect = new T.Vector4(), hidden = [];
    const visibleBounds = new WeakMap();
    function intersects(object, local) {
        let entry = visibleBounds.get(object);
        if (!entry) {
            entry = { matrix: new T.Matrix4(), box: new T.Box3() };
            visibleBounds.set(object,entry);
        }
        // A shared geometry can have its bounding box edited in place.
        if (!entry.local || !entry.matrix.equals(object.matrixWorld) || !entry.local.equals(local)) {
            (entry.local ??= new T.Box3()).copy(local);
            entry.matrix.copy(object.matrixWorld);
            entry.box.copy(local).applyMatrix4(entry.matrix);
        }
        return frustum.intersectsBox(entry.box);
    }
    function bounds(object) {
        if (!object.isMesh || object.isSkinnedMesh || object.morphTargetInfluences) return null;
        if (object.isInstancedMesh) return instanceRenderBox(object);
        const geometry = object.geometry;
        if (!geometry?.attributes.position) return null;
        if (!geometry.boundingBox) geometry.computeBoundingBox();
        return geometry.boundingBox;
    }
    function screenRect() {
        const { width, height, viewport, scissorTest } = pass.renderTargetDepthBuffer;
        if (!width || !height || scissorTest || viewport.x || viewport.y ||
            viewport.z !== width || viewport.w !== height || pass.renderCamera.isArrayCamera) return false;
        view.multiplyMatrices(pass.renderCamera.projectionMatrix, pass.renderCamera.matrixWorldInverse);
        world.makeEmpty();
        let unknown = false;
        for (const root of pass.selectedObjects) root.traverseVisible(object => {
            if (!object.isMesh) return;
            // Canvas 8's mask shader samples depth in prototype space on
            // instances. Its sample can lie outside the visible instance.
            if (object.isInstancedMesh) { unknown = true; return; }
            const local = bounds(object);
            if (!local) unknown = true;
            else world.union(box.copy(local).applyMatrix4(object.matrixWorld));
        });
        if (unknown || world.isEmpty()) return false;
        let left = Infinity, bottom = Infinity, right = -Infinity, top = -Infinity;
        for (let i = 0; i < 8; i++) {
            clip.set((i & 1 ? world.max : world.min).x, (i & 2 ? world.max : world.min).y,
                (i & 4 ? world.max : world.min).z, 1).applyMatrix4(view);
            if (!(clip.w > 0 && clip.z >= -clip.w)) return false;
            const x = (clip.x / clip.w + 1) * width / 2, y = (clip.y / clip.w + 1) * height / 2;
            left = Math.min(left, x); right = Math.max(right, x);
            bottom = Math.min(bottom, y); top = Math.max(top, y);
        }
        const pad = Math.ceil(pass.edgeThickness + 2 * pass.edgeGlow + 12);
        left = Math.max(0, Math.floor(left) - pad); right = Math.min(width, Math.ceil(right) + pad);
        bottom = Math.max(0, Math.floor(bottom) - pad); top = Math.min(height, Math.ceil(top) + pad);
        const w = right - left, h = top - bottom;
        if (!(w > 0 && h > 0) || w * h >= width * height) return false;
        rect.set(left, bottom, w, h);
        crop.set(width/w, 0, 0, (width-left-right)/w, 0, height/h, 0, (height-bottom-top)/h,
            0, 0, 1, 0, 0, 0, 0, 1);
        frustum.setFromProjectionMatrix(crop.multiply(view));
        return true;
    }
    pass.render = function(renderer, ...args) {
        if (!this.selectedObjects.length) return original.call(this, renderer, ...args);
        const shadows = renderer.shadowMap, auto = shadows.autoUpdate, needs = shadows.needsUpdate;
        const render = renderer.render;
        const cropped = screenRect();
        const scene3d = this.renderScene, targetBefore = renderer.getRenderTarget();
        const background = scene3d.background, override = scene3d.overrideMaterial, autoClear = renderer.autoClear;
        const toggle = this.changeVisibilityOfNonSelectedObjects;
        const ownToggle = Object.hasOwn(this,"changeVisibilityOfNonSelectedObjects");
        // A single mesh-only subtree (a flat or modeled token) can be passed
        // directly to the mask draw. Ancestor visibility is tested as in r132.
        const root = this.selectedObjects.length === 1 ? this.selectedObjects[0] : null;
        let simple = !!root && root !== scene3d, reachable = true;
        if (simple) {
            root.traverse(n => { if (n.isSprite || n.isLine || n.isPoints || n.isLOD || n.isLight) simple = false; });
            let parent = root.parent;
            for (; parent && parent !== scene3d; parent = parent.parent) {
                if (!parent.visible || parent.isMesh || parent.isSprite || parent.isLine || parent.isPoints) reachable = false;
                if (parent.isLOD) simple = false;
            }
            if (parent !== scene3d) reachable = false;
        }
        shadows.autoUpdate = shadows.needsUpdate = false;
        stats.outlines++;
        try {
            if (simple) this.changeVisibilityOfNonSelectedObjects = () => {};
            renderer.render = function(scene, camera) {
                const target = this.getRenderTarget();
                if (simple && scene === scene3d && target === pass.renderTargetMaskBuffer) {
                    const children = scene.children;
                    scene.children = reachable ? [root] : [];
                    try { return render.apply(this,arguments); }
                    finally { scene.children = children; }
                }
                if (!cropped) return render.apply(this,arguments);
                if (scene === pass.fsQuad._mesh && target && !target.scissorTest &&
                    (target !== args[1] || pass.fsQuad.material === pass.overlayMaterial)) {
                    // The quarter-resolution halo is multiplied by zero in the
                    // stock overlay when glow is zero. The native clear remains.
                    if (!pass.edgeGlow && (target === pass.renderTargetBlurBuffer2 || target === pass.renderTargetEdgeBuffer2))
                        return;
                    const depth = pass.renderTargetDepthBuffer;
                    const scaleX = target.width/depth.width, scaleY = target.height/depth.height;
                    const ratio = pass.downSampleRatio;
                    const radius = ratio * (Math.abs(pass.edgeThickness) + 2 * Math.abs(pass.separableBlurMaterial2.uniforms.kernelRadius.value) + 6);
                    // Intermediate stages compute an additional filter footprint
                    // around the final composite, including bilinear neighbors.
                    const pad = Math.ceil(radius * (target === args[1] ? 1 : 3));
                    const x = Math.max(0,Math.floor((rect.x-pad)*scaleX));
                    const y = Math.max(0,Math.floor((rect.y-pad)*scaleY));
                    const right = Math.min(target.width,Math.ceil((rect.x+rect.z+pad)*scaleX));
                    const top = Math.min(target.height,Math.ceil((rect.y+rect.w+pad)*scaleY));
                    this.state.scissor(postRect.set(x,y,right-x,top-y));
                    this.state.setScissorTest(true);
                    try { return render.apply(this,arguments); }
                    finally { this.state.scissor(target.scissor); this.state.setScissorTest(false); }
                }
                if (target !== pass.renderTargetDepthBuffer || scene !== pass.renderScene) return render.apply(this, arguments);
                stats.cropped++;
                this.state.scissor(rect);
                this.state.setScissorTest(true);
                outlineVolumes.set(scene,frustum);
                try {
                    scene.traverseVisible(object => {
                        if (object.children.length) return;
                        const local = bounds(object);
                        if (local && !intersects(object,local)) { hidden.push(object); object.visible = false; }
                    });
                    stats.depthObjectsCulled += hidden.length;
                    return render.apply(this, arguments);
                } finally {
                    outlineVolumes.delete(scene);
                    for (const object of hidden) object.visible = true;
                    hidden.length = 0;
                    this.state.scissor(target.scissor);
                    this.state.setScissorTest(target.scissorTest);
                }
            };
            return original.call(this, renderer, ...args);
        } catch (error) {
            scene3d.traverse(n => { if (this._visibilityCache.has(n.uuid)) n.visible = this._visibilityCache.get(n.uuid); });
            this._visibilityCache.clear();
            scene3d.background = background;
            scene3d.overrideMaterial = override;
            renderer.autoClear = autoClear;
            renderer.setClearColor(this._oldClearColor,this.oldClearAlpha);
            renderer.setRenderTarget(targetBefore);
            if (args[3]) renderer.state.buffers.stencil.setTest(true);
            throw error;
        } finally {
            if (simple && ownToggle) this.changeVisibilityOfNonSelectedObjects = toggle;
            else if (simple) delete this.changeVisibilityOfNonSelectedObjects;
            renderer.render = render;
            shadows.autoUpdate = auto;
            shadows.needsUpdate = needs;
        }
    };
    pass.__fvttTurboOutline = true;
}
