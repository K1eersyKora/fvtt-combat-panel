// r132's ordinary directional PCF pass uses the shadow camera and the visible
// casters on the view camera's layers. Compare inputs directly (no hash). Any
// unsupported caster or program takes the original full-resolution path.
export function installShadowCache(engine, stats) {
    const T = engine.THREE, renderer = engine.renderer, shadows = renderer.shadowMap;
    const render = shadows.render, bind = renderer.setRenderTarget;
    const updateMatrices = new T.DirectionalLight().shadow.updateMatrices;
    const remembered = [], geometrySeen = new Set(), materialSeen = new Set(), texturesSeen = new Set();
    const observedResources = new WeakSet();
    let valid = false, target, fallbackScene, writing = false, cursor, same, unsupported;
    function invalidate() { valid = false; target = fallbackScene = null; remembered.length = 0; }
    Hooks.on("canvasTearDown", invalidate);
    Hooks.on("3DCanvasSceneReady", invalidate);
    Hooks.on("3DCanvasToggleMode", active => { if (!active) invalidate(); });
    renderer.domElement.addEventListener("webglcontextlost",invalidate);
    renderer.domElement.addEventListener("webglcontextrestored",invalidate);
    renderer.setRenderTarget = function(next) {
        if (!writing && next && next === target) valid = false;
        return bind.apply(this,arguments);
    };
    function field(value) {
        if (remembered[cursor] !== value) {
            same = false;
            remembered[cursor] = value;
        }
        cursor++;
    }
    function matrix(m) { for (const value of m.elements) field(value); }
    function observe(resource) {
        if (observedResources.has(resource)) return;
        observedResources.add(resource);
        resource.addEventListener("dispose",invalidate);
    }
    function buffer(attr) {
        field(attr);
        if (!attr) return;
        const data = attr.data ?? attr;
        if (attr.isGLBufferAttribute) unsupported = "external GPU buffer";
        field(data.array);field(data.version);field(attr.count);
        field(attr.itemSize);field(attr.normalized);field(attr.offset);field(data.stride);
    }
    function geometry(g) {
        field(g);
        if (geometrySeen.has(g)) return;
        geometrySeen.add(g);
        if (!g?.isBufferGeometry || g.isInstancedBufferGeometry || !g.attributes.position ||
            Object.keys(g.morphAttributes).length) { unsupported = "animated/custom geometry"; return; }
        observe(g);
        buffer(g.attributes.position);buffer(g.attributes.uv);buffer(g.index);
        field(g.drawRange.start);field(g.drawRange.count);field(g.groups.length);
        for (const group of g.groups) {field(group.start);field(group.count);field(group.materialIndex);}
        const sphere = g.boundingSphere;
        field(sphere?.radius);field(sphere?.center.x);field(sphere?.center.y);field(sphere?.center.z);
    }
    function texture(t) {
        field(t);
        if (!t || texturesSeen.has(t)) return;
        texturesSeen.add(t);
        observe(t);
        const image = t.image;
        if (!image || t.isVideoTexture || t.isRenderTargetTexture ||
            !(image instanceof HTMLImageElement || image instanceof ImageBitmap || t.isDataTexture)) {
            unsupported = "dynamic shadow texture"; return;
        }
        field(image);field(image.currentSrc);field(image.width);field(image.height);field(t.version);
        field(t.wrapS);field(t.wrapT);field(t.magFilter);field(t.minFilter);field(t.flipY);
        field(t.format);field(t.type);field(t.encoding);field(t.premultiplyAlpha);field(t.anisotropy);
        field(t.offset.x);field(t.offset.y);field(t.repeat.x);field(t.repeat.y);
        field(t.center.x);field(t.center.y);field(t.rotation);field(t.matrixAutoUpdate);matrix(t.matrix);
    }
    function depthMaterial(m) {
        field(m);
        if (!m) return;
        if (!m.isMeshDepthMaterial || m.onBeforeCompile !== T.Material.prototype.onBeforeCompile ||
            m.defines || m.stencilWrite || m.blending !== T.NormalBlending || m.transparent ||
            m.depthPacking !== T.RGBADepthPacking) { unsupported = "custom shadow program"; return; }
        field(m.version);field(m.depthTest);field(m.depthWrite);field(m.depthFunc);field(m.colorWrite);field(m.opacity);
        field(m.polygonOffset);field(m.polygonOffsetFactor);field(m.polygonOffsetUnits);field(m.alphaToCoverage);
        texture(m.map);
    }
    function material(m) {
        field(m);
        if (materialSeen.has(m)) return;
        materialSeen.add(m);
        if (!m || m.displacementMap || m.clippingPlanes?.length) {
            unsupported = "displaced/clipped material"; return;
        }
        field(m.visible);field(m.side);field(m.shadowSide);field(m.wireframe);
        field(m.wireframeLinewidth);field(m.linewidth);field(m.version);
        field(m.alphaTest);texture(m.alphaMap);
    }
    function visit(node, layers) {
        if (unsupported || !node.visible) return;
        if (node.castShadow && node.layers.test(layers) && (node.isMesh || node.isLine || node.isPoints)) {
            if (!node.isMesh || node.isSkinnedMesh || node.morphTargetInfluences?.length) {
                unsupported = "animated caster " + node.type + " " + node.name; return;
            }
            field(node);field(node.frustumCulled);matrix(node.matrixWorld);
            geometry(node.geometry);
            depthMaterial(node.customDepthMaterial);
            if (node.isInstancedMesh) {field(node.count);buffer(node.instanceMatrix);}
            if (Array.isArray(node.material)) {
                field(node.material.length);
                for (const mat of node.material) material(mat);
            } else material(node.material);
        }
        for (const child of node.children) visit(child,layers);
    }
    shadows.render = function(lights,scene,camera) {
        if (!shadows.enabled || (!shadows.autoUpdate && !shadows.needsUpdate) || !lights.length)
            return render.apply(this,arguments);
        const light = lights[0], s = light.shadow, cam = s?.camera;
        if (scene === fallbackScene || scene !== engine.scene || scene.overrideMaterial || camera !== engine.camera ||
            lights.length !== 1 || !light.isDirectionalLight || !s?.isDirectionalLightShadow ||
            !cam?.isOrthographicCamera || cam.parent || cam.matrixAutoUpdate === false || renderer.xr.isPresenting ||
            renderer.clippingPlanes.length || ![T.PCFShadowMap,T.PCFSoftShadowMap].includes(shadows.type) ||
            s.getViewportCount() !== 1 || s.updateMatrices !== updateMatrices ||
            s.autoUpdate === false || s.map?.scissorTest) {
            valid = false;
            stats.shadowUnsupported++;
            return render.apply(this,arguments);
        }
        cursor = 0; same = valid && !shadows.needsUpdate && !s.needsUpdate &&
            s.map && renderer.properties.get(s.map).__webglFramebuffer; unsupported = null;
        field(scene);field(light);field(s);field(s.map);field(shadows.type);field(camera.layers.mask);
        field(T.ShaderLib.depth.vertexShader);field(T.ShaderLib.depth.fragmentShader);
        field(s.mapSize.x);field(s.mapSize.y);field(s.map?.width);field(s.map?.height);field(s.map?.texture.version);
        field(s.map?.depthBuffer);field(s.map?.stencilBuffer);
        const viewport = s.getViewport(0), extent = s.getFrameExtents();
        field(viewport.x);field(viewport.y);field(viewport.z);field(viewport.w);field(extent.x);field(extent.y);
        field(cam.up.x);field(cam.up.y);field(cam.up.z);field(cam.scale.x);field(cam.scale.y);field(cam.scale.z);
        matrix(light.matrixWorld);matrix(light.target.matrixWorld);matrix(cam.projectionMatrix);matrix(s.matrix);
        geometrySeen.clear();materialSeen.clear();texturesSeen.clear();
        visit(scene,camera.layers);
        same &&= cursor === remembered.length;
        remembered.length = cursor;
        geometrySeen.clear();materialSeen.clear();texturesSeen.clear();
        if (unsupported) {
            stats.shadowUnsupported++;
            stats.lastShadowFallback = unsupported;
            valid = false;
            fallbackScene = scene;
        } else if (same && s.map && target === s.map) { stats.shadowHits++; return; }
        stats.shadowRedraws++;
        writing = true;
        try {
            const result = render.apply(this,arguments);
            target = s.map;
            valid = !unsupported && !!target;
            return result;
        } catch (error) { valid = false; throw error; }
        finally { writing = false; }
    };
}
