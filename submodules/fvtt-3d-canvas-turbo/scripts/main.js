import { ID, hasLibWrapper, requireMutableMethod, wrapMethod, wrapPath } from "./compat-wrapper.js";
import { batchScene, canBatch, copyBatchBounds, expandBatchBounds, originalBatchBounds } from "./batches.js";
import { installCache } from "./model-cache.js";
import { installSpatial } from "./spatial.js";
import { installOutline } from "./outline.js";
import { installShadowCache } from "./shadows.js";
import { installFog } from "./fog.js";

const engineId = "levels-3d-preview";
const enginePath = "game.Levels3DPreview.";
const counters = { outlines: 0, cropped: 0, depthObjectsCulled: 0, spatialChecks: 0, spatialRejected: 0,
    sightRequests: 0, sightFlushes: 0, shaderCalls: 0, shaderMs: 0, fogDecodes: 0, fogReuses: 0,
    shadowHits: 0, shadowRedraws: 0, shadowUnsupported: 0, bvhBuilt: 0, bvhReused: 0 };
const features = {}, issues = new Map(), batches = new Map();
let mode = "standby", cache, saveExploration;
const setting = name => game.settings.get(ID, name);
const diagnose = (name, error) => issues.set(name, String(error?.message ?? error));
const getPerfStats = () => structuredClone({
    active: !!game.modules.get(ID)?.active, engineDetected: !!game.modules.get(engineId)?.active,
    mode, wrapper: hasLibWrapper() ? "libWrapper" : "native", features, ...counters,
    diagnostics: Object.fromEntries(issues), batches: Object.fromEntries(batches), ...cache?.stats(),
});

Hooks.once("init", () => {
    const register = (name, config) => game.settings.register(ID, name,
        { scope: "client", config: true, requiresReload: true, ...config });
    register("batchMode", { name: "静态 GLB 合批", type: String, default: "safe-auto",
        choices: { "safe-auto": "自动合批高重复度静态模型", off: "关闭合批" } });
    register("batchExcludePatterns", { name: "合批排除路径", hint: "以逗号分隔的路径关键词，不区分大小写。",
        type: String, default: "fvtt-fane-3d,fvtt-tomb-3d" });
    register("maxInactiveScenes", { name: "保留最近离开的场景数", type: Number, default: 1,
        range: { min: 0, max: 16, step: 1 } });
    register("qualityPreset", { name: "三维画质", type: String, default: "ultra",
        choices: { ultra: "原画质", balanced: "均衡（2048 阴影）", performance: "性能（1024 阴影、85% 分辨率）" } });
    game.modules.get(ID).api = Object.freeze({ getPerfStats });
    // The engine's ready hook later installs a WRAPPER that returns void.
    // Only capture a plain pre-ready method, never a previously installed accessor.
    const proto = globalThis.foundry?.canvas?.perception?.FogManager?.prototype;
    if (game.modules.get(engineId)?.active && proto) {
        const candidate = Object.getOwnPropertyDescriptor(proto, "save")?.value;
        if (typeof candidate === "function") saveExploration = candidate;
    }
});

function installFeature(name, install) {
    const undo = [];
    const register = (path, fn, type) => undo.push(wrapPath(path, fn, type));
    const engineMethod = (path, fn, type) => register(enginePath + path, fn, type);
    const local = (object, key, fn) => undo.push(wrapMethod(object, key, fn));
    try {
        install({ register, engineMethod, local });
        features[name] = true;
    } catch (error) {
        for (const restore of undo.reverse()) restore();
        features[name] = false;
        diagnose(name, error);
    }
}

async function helper(path, name) {
    try {
        const url = foundry.utils.getRoute("modules/" + engineId + "/scripts/" + path);
        const value = (await import(new URL(url, document.baseURI).href))[name];
        if (typeof value !== "function") throw Error("Missing export " + name);
        return value;
    } catch (error) { diagnose(name, error); }
}

function installBatches(engine, engineMethod, mergeReady) {
    const optimized = new WeakSet();
    const patterns = String(setting("batchExcludePatterns")).toLowerCase().split(/[,，\n]/).map(s => s.trim()).filter(Boolean);
    for (const method of ["simplifyGeometry", "applyTransforms"]) {
        engineMethod("helpers." + method, function(next, model, ...args) {
            if (!optimized.has(model)) return next(model, ...args);
        }, "MIXED");
    }
    engineMethod("THREE.Box3.prototype.expandByObject", function(next, node, ...args) {
        const bounds = originalBatchBounds(node);
        return bounds ? expandBatchBounds(engine.THREE, this, node, bounds) : next(node, ...args);
    }, "MIXED");
    engineMethod("loader.loadAsync", async function(next, path, ...args) {
        const gltf = await next(path, ...args);
        try {
            const url = new URL(path, document.baseURI);
            const pathname = decodeURIComponent(url.pathname).toLowerCase();
            if (!pathname.endsWith(".glb") || patterns.some(pattern => pathname.includes(pattern)) || !canBatch(gltf, engine.THREE)) return gltf;
            const merge = await mergeReady;
            if (!merge) return gltf;
            const start = performance.now();
            const batch = batchScene(engine.THREE, merge, gltf);
            if (!batch) return gltf;
            optimized.add(gltf.scene);
            if (batches.size >= 128 && !batches.has(url.pathname)) batches.delete(batches.keys().next().value);
            batches.set(url.pathname, { ...batch, batchMs: performance.now() - start });
        } catch (error) { diagnose("batch model", error); }
        return gltf;
    });
}

function installClone(engineMethod) {
    engineMethod("helpers.cloneMesh", function(next, source, ...args) {
        const clone = next(source, ...args);
        copyBatchBounds(source, clone);
        cache?.clone(clone.material);
        if (source.isInstancedMesh && originalBatchBounds(source) && source.geometry.attributes.tangent && clone.material?.normalMap) {
            const compile = clone.material.onBeforeCompile;
            clone.material.onBeforeCompile = function(shader, renderer) {
                compile.call(this, shader, renderer);
                shader.vertexShader = shader.vertexShader.replace("#include <defaultnormal_vertex>",
                    "#if defined(USE_TANGENT) && defined(USE_INSTANCING)\nobjectTangent = mat3(instanceMatrix) * objectTangent;\n#endif\n#include <defaultnormal_vertex>");
            };
        }
        return clone;
    });
}

function installBVH(engineMethod) {
    const builds = new WeakMap();
    engineMethod("THREE.BufferGeometry.prototype.computeBoundsTree", function(next, ...args) {
        const position = this.attributes.position;
        const version = (position?.data ?? position)?.version;
        const old = builds.get(this);
        if (!args.length && this.boundsTree && (!old || (old.tree === this.boundsTree &&
            old.position === position && old.version === version && old.index === this.index && old.indexVersion === this.index?.version))) {
            counters.bvhReused++;
            return this.boundsTree;
        }
        const result = next(...args);
        builds.set(this, { tree: this.boundsTree, position, version, index: this.index, indexVersion: this.index?.version });
        counters.bvhBuilt++;
        return result;
    }, "MIXED");
}

function quality(engine) {
    const preset = setting("qualityPreset");
    if (preset === "ultra") return;
    const limit = preset === "balanced" ? 2048 : 1024;
    engine.scene.traverse(light => {
        const shadow = light.shadow;
        if (!shadow || Math.max(shadow.mapSize.x, shadow.mapSize.y) <= limit) return;
        shadow.mapSize.min(new engine.THREE.Vector2(limit, limit));
        shadow.map?.dispose(); shadow.map = null;
        shadow.mapPass?.dispose(); shadow.mapPass = null;
        shadow.needsUpdate = true;
    });
    if (engine.bloomPass) engine.bloomPass.enabled = false;
    if (engine.bokeh) engine.bokeh.enabled = false;
    if (preset === "performance") {
        engine.renderer.setPixelRatio(engine.resolutionMulti * 0.85);
        engine.composer.setPixelRatio(engine.resolutionMulti * 0.85);
        engine.resizeCanvasToDisplaySize();
    }
}

Hooks.once("3DCanvasInit", engine => {
    const mod = game.modules.get(engineId);
    if (!mod?.active || !engine) return;
    if (mod.version !== "8.0.0" || engine.THREE?.REVISION !== "132") {
        mode = "unsupported";
        diagnose("engine", "Supported renderer: 3D Canvas 8.0.0 / Three r132");
        return;
    }
    const legacy = Array.from(game.modules.values()).some(m => m.active && m.id !== ID &&
        (Array.from(m.esmodules ?? []).some(path => /(?:^|\/)performance-120\.js(?:\?|$)/.test(path)) &&
        Array.from(m.esmodules ?? []).some(path => /(?:^|\/)render-120\.js(?:\?|$)/.test(path))));
    if (globalThis.__fvtt3dCanvasTurboInstalled || legacy) { mode = "coexisting"; return; }
    globalThis.__fvtt3dCanvasTurboInstalled = true;
    mode = "active";
    installFeature("bvh", ({ engineMethod }) => installBVH(engineMethod));
    installFeature("clones", ({ engineMethod }) => installClone(engineMethod));
    installFeature("modelCache", ({ engineMethod, register }) => {
        const save = (fn, type) => {
            if (saveExploration && hasLibWrapper()) register("foundry.canvas.perception.FogManager.prototype.save", fn, type);
            else diagnose("save queue", "Ordered inner save hook unavailable");
        };
        cache = installCache(engine, engineMethod, save, () => Math.max(0, Math.min(16, Math.trunc(setting("maxInactiveScenes")) || 0)));
    });
    if (setting("batchMode") === "safe-auto" && features.clones) {
        const merge = helper("lib/BufferGeometryUtils.js", "mergeBufferGeometries").then(value => {
            if (!value) features.batches = false;
            return value;
        });
        installFeature("spatial", () => {
            requireMutableMethod(engine.THREE.Frustum?.prototype, "intersectsObject");
            requireMutableMethod(engine.renderer, "render");
            requireMutableMethod(engine.renderer?.shadowMap, "render");
            installSpatial(engine, counters);
        });
        if (features.spatial) installFeature("batches", ({ engineMethod }) => installBatches(engine, engineMethod, merge));
    }
    installFeature("shadows", () => {
        requireMutableMethod(engine.renderer, "setRenderTarget");
        requireMutableMethod(engine.renderer?.shadowMap, "render");
        installShadowCache(engine, counters);
    });
    void helper("systems/Fog.js", "Fog").then(Fog => {
        if (!Fog) { features.fog = false; return; }
        installFeature("fog", ({ register, local }) => {
            let wrapFog = (name, fn) => local(Fog.prototype, name, fn);
            if (hasLibWrapper()) {
                // libWrapper can share an accessor already installed on this prototype.
                if (CONFIG.FVTT3DCanvasTurboFog && CONFIG.FVTT3DCanvasTurboFog !== Fog) throw Error("Fog alias already in use");
                CONFIG.FVTT3DCanvasTurboFog = Fog;
                wrapFog = (name, fn) => register("CONFIG.FVTT3DCanvasTurboFog.prototype." + name, fn, "MIXED");
            }
            installFog(engine, counters, register, wrapFog, saveExploration, diagnose);
        });
    });
    Hooks.on("3DCanvasSceneReady", () => {
        installFeature("outline", () => {
            installOutline(engine.THREE, engine.outline?.controlledOutline, counters);
            installOutline(engine.THREE, engine.outline?.hoveredOutline, counters);
        });
        installFeature("quality", () => quality(engine));
    });
});

