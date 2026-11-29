import { instanceCells, instanceRenderBox, isBatchPrototype } from "./batches.js";

export const outlineVolumes = new WeakMap();

// Keep the authoritative mesh, instance order, raycasts and shadow caster
// intact. Only the camera's transient draw list needs a compact matrix buffer.
export function installSpatial(engine, stats) {
    const T = engine.THREE, renderer = engine.renderer;
    const proxies = new WeakSet(), owners = new WeakMap(), live = new Set();
    const transformed = new WeakMap();
    const originalTest = T.Frustum.prototype.intersectsObject;
    const render = renderer.render, shadows = renderer.shadowMap.render;
    let frame, shadowPass = false;
    function release() {
        for (const owner of live) {
            owners.delete(owner.mesh);
            owner.proxy.dispose();
        }
        live.clear();
    }
    Hooks.on("canvasTearDown", release);
    Hooks.on("3DCanvasToggleMode", on => { if (!on) release(); });
    Hooks.on("3DCanvasSceneReady", release);
    function physical(mesh, local) {
        let cache = transformed.get(mesh);
        if (!cache) {
            cache = { matrix: new T.Matrix4(), box: new T.Box3(), cells: [] };
            transformed.set(mesh,cache);
        } else if (cache.matrix.equals(mesh.matrixWorld)) return cache;
        cache.matrix.copy(mesh.matrixWorld);
        cache.box.copy(local).applyMatrix4(cache.matrix);
        for (const [i, cell] of (instanceCells(mesh) ?? []).entries()) {
            (cache.cells[i] ??= new T.Box3()).copy(cell.box).applyMatrix4(cache.matrix);
        }
        return cache;
    }
    function submit(mesh, cells, bits) {
        let owner = owners.get(mesh);
        if (!owner) {
            const proxy = new T.InstancedMesh(mesh.geometry,mesh.material,mesh.count);
            // Synchronous picking from another object's draw callback still
            // sees the complete canonical mesh, exactly once.
            proxy.raycast = () => {};
            proxy.frustumCulled = true;
            proxy.matrixAutoUpdate = false;
            proxy.instanceMatrix.setUsage(T.DynamicDrawUsage);
            const membership = new Uint16Array(mesh.count);
            cells.forEach((cell,i) => { for (const id of cell.ids) membership[id] = 1 << i; });
            owner = {mesh,proxy,bits:0,membership};
            owners.set(mesh,owner); live.add(owner); proxies.add(proxy);
        }
        const proxy = owner.proxy;
        if (bits !== owner.bits) {
            const from = mesh.instanceMatrix.array, to = proxy.instanceMatrix.array;
            let count = 0;
            for (let id = 0; id < mesh.count; id++) if (bits & owner.membership[id]) {
                for (let j = 0; j < 16; j++) to[count*16+j] = from[id*16+j];
                count++;
            }
            proxy.count = count;
            proxy.instanceMatrix.updateRange.count = count * 16;
            proxy.instanceMatrix.needsUpdate = true;
            owner.bits = bits;
        }
        proxy.material = mesh.material;
        proxy.receiveShadow = mesh.receiveShadow;
        proxy.layers.mask = mesh.layers.mask;
        proxy.renderOrder = mesh.renderOrder;
        proxy.matrixWorld.copy(mesh.matrixWorld);
        proxy.parent = mesh;
        mesh.children.push(proxy);
        frame.push(proxy);
    }
    T.Frustum.prototype.intersectsObject = function(object) {
        if (proxies.has(object)) return !shadowPass;
        const local = instanceRenderBox(object);
        if (!local) return (object.isInstancedMesh && isBatchPrototype(object.geometry)) || originalTest.call(this,object);
        const world = physical(object,local);
        stats.spatialChecks++;
        if (!this.intersectsBox(world.box)) { stats.spatialRejected++; return false; }
        if (!frame || shadowPass || !world.cells.length || object.instanceColor ||
            object.onBeforeRender !== T.Object3D.prototype.onBeforeRender ||
            object.onAfterRender !== T.Object3D.prototype.onAfterRender) return true;
        let bits = 0;
        const volume = outlineVolumes.get(engine.scene) ?? this;
        for (let i = 0; i < world.cells.length; i++) if (volume.intersectsBox(world.cells[i])) bits |= 1 << i;
        if (bits === (1 << world.cells.length)-1) return true;
        if (bits) submit(object,instanceCells(object),bits);
        stats.spatialRejected++;
        return false;
    };
    renderer.shadowMap.render = function(...args) {
        const before = shadowPass;
        shadowPass = true;
        try { return shadows.apply(this,args); }
        finally { shadowPass = before; }
    };
    renderer.render = function(scene,camera) {
        const previous = frame;
        frame = scene === engine.scene && camera === engine.camera && !renderer.xr.isPresenting ? [] : null;
        try { return render.apply(this,arguments); }
        finally {
            if (frame) for (const proxy of frame) {
                const children = proxy.parent.children;
                children.splice(children.indexOf(proxy),1);
                proxy.parent = null;
            }
            frame = previous;
        }
    };
}
