// Canvas 8.0.0 / Three r132. Keep calibration separate from the geometry's
// local bounds: the latter belong to the prototype and are used by raycast.
const calibration = new WeakMap();
// Calibration follows the legacy loader's rounded transforms. Culling uses
// the physical instance matrices and the actual prototype geometry instead.
const renderBoxes = new WeakMap();
const physicalSources = new WeakMap();
export const isBatchPrototype = geometry => physicalSources.has(geometry);
export function instanceRenderBox(node) {
    const box = renderBoxes.get(node);
    if (!box) return;
    const source = physicalSources.get(node.geometry), pos = node.geometry?.attributes.position;
    if (source && pos && source.position === pos && source.version === (pos.data ?? pos).version &&
        !node.instanceMatrix.version && node.count === node.instanceMatrix.count) return box;
}
const layouts = new WeakMap();
export const instanceCells = node => layouts.get(node);
export const originalBatchBounds = node => calibration.get(node);
// MeshBVH partitions geometry.index.array in place. Different glTF primitives
// can share an index accessor while using different positions and BVH splits.
// Give each distinct geometry its own index before the engine can build a BVH.
function isolateIndices(root, protectedNodes, protectedGeometry, originalIndices) {
    const seen = new Set();
    root.traverse(n => {
        const g = n.geometry;
        if (!g?.index || seen.has(g) || protectedNodes.has(n) || protectedGeometry.has(g)) return;
        seen.add(g);
        originalIndices.set(g, g.index);
        g.setIndex(g.index.clone());
    });
}
export function copyBatchBounds(source, clone) {
    const bounds = calibration.get(source);
    if (bounds) calibration.set(clone, bounds);
    if (renderBoxes.has(source)) {
        renderBoxes.set(clone, renderBoxes.get(source));
        if (layouts.has(source)) layouts.set(clone, layouts.get(source));
        clone.frustumCulled = true;
    }
}

function axisAligned(m) {
    const e = m.elements;
    return !e[1] && !e[2] && !e[4] && !e[6] && !e[8] && !e[9];
}

export function expandBatchBounds(T, box, node, bounds) {
    node.updateWorldMatrix(false, false);
    if (axisAligned(node.matrixWorld)) return box.union(bounds.box.clone().applyMatrix4(node.matrixWorld));
    const matrix = new T.Matrix4(), tmp = new T.Box3();
    for (const part of bounds.parts) {
        matrix.multiplyMatrices(node.matrixWorld, part.matrix);
        box.union(tmp.copy(part.box).applyMatrix4(matrix));
    }
    return box;
}

const interactionName = /door|leaf|gear|gate|secret|lever|trap|collision|sight|teleport|portal|button|trigger|switch|interact/i;
const scriptKey = /script|macro|handler|onClick|onInteract|animationMixer/i;
function scripted(data) {
    if (!data || typeof data !== "object") return false;
    return Object.entries(data).some(([key, value]) => scriptKey.test(key) || (value && typeof value === "object" && scripted(value)));
}
function interactive(node) {
    return interactionName.test(node.name) || Object.keys(node.userData ?? {}).some(key => interactionName.test(key));
}

// Require a substantial repetition gain before changing the engine's normal loader path.
export function canBatch(gltf, T) {
    if (!gltf?.scene?.traverse || gltf.animations?.length || gltf.scenes?.length > 1) return false;
    let unsafe = false, eligible = 0, repeats = 0;
    const geometries = new Set();
    const visit = (node, protectedParent) => {
        const customDraw = node.onBeforeRender !== T.Object3D.prototype.onBeforeRender ||
            node.onAfterRender !== T.Object3D.prototype.onAfterRender;
        const customMaterial = [node.material].flat().some(material => material &&
            (material.isShaderMaterial || material.onBeforeCompile !== T.Material.prototype.onBeforeCompile));
        if (node.isBone || node.isSkinnedMesh || node.morphTargetInfluences || node.isLOD ||
            node.isInstancedMesh || node.isCamera || node.isLight ||
            customDraw || customMaterial || node.customDepthMaterial || node.customDistanceMaterial ||
            node._listeners && Object.keys(node._listeners).length || scripted(node.userData) ||
            node.userData?.gltfExtensions || Object.keys(node.geometry?.morphAttributes ?? {}).length) unsafe = true;
        const protectedNode = protectedParent || interactive(node) || !node.visible;
        if (node.isMesh && !protectedNode && !node.children.length && !Array.isArray(node.material) &&
            node.geometry?.attributes?.position && !node.material?.transparent) {
            eligible++;
            if (geometries.has(node.geometry)) repeats++;
            geometries.add(node.geometry);
        }
        for (const child of node.children) visit(child, protectedNode);
    };
    visit(gltf.scene, false);
    return !unsafe && repeats >= 24 && repeats >= eligible / 4;
}

function protectedNodes(T, gltf) {
    const nodes = new Set();
    for (const clip of gltf.animations ?? []) for (const track of clip.tracks) {
        const parsed = T.PropertyBinding.parseTrackName(track.name);
        const target = T.PropertyBinding.findNode(gltf.scene, parsed.nodeName);
        // Unresolved tracks may be bound later by the mixer.
        (target ?? gltf.scene).traverse(n => nodes.add(n));
    }
    gltf.scene.traverse(n => {
        const tagged = interactive(n) || ["isDoor", "doorId", "collision", "sight", "cameraCollision"].some(key => key in n.userData);
        if (n.isSkinnedMesh || n.isBone || n.morphTargetInfluences || !n.visible || tagged || (n.isGroup && n.renderOrder)) n.traverse(o => nodes.add(o));
    });
    return nodes;
}

function insert(groups, key, item) {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
}

function rawAttribute(attribute, T) {
    const { array, itemSize, count, normalized } = attribute;
    const signed = array instanceof Int8Array || array instanceof Int16Array || array instanceof Int32Array;
    const integer = !(array instanceof Float32Array || array instanceof Float64Array);
    const scale = normalized && integer ? 2 ** (array.BYTES_PER_ELEMENT * 8 - Number(signed)) - 1 : 1;
    const result = new Float32Array(count * itemSize);
    const stride = attribute.isInterleavedBufferAttribute ? attribute.data.stride : itemSize;
    const offset = attribute.offset ?? 0;
    for (let i = 0; i < count; i++) for (let j = 0; j < itemSize; j++) {
        const value = array[i * stride + offset + j];
        result[i * itemSize + j] = normalized && signed ? Math.max(-1, value / scale) : value / scale;
    }
    return new T.BufferAttribute(result, itemSize);
}

function bake(T, node, matrix) {
    const geometry = new T.BufferGeometry();
    for (const [name, attr] of Object.entries(node.geometry.attributes)) geometry.setAttribute(name, rawAttribute(attr, T));
    if (node.geometry.index) geometry.setIndex(node.geometry.index);
    return geometry.applyMatrix4(matrix);
}

function hasShear(matrix) {
    const e = matrix.elements;
    for (const [a,b] of [[0,4], [0,8], [4,8]]) {
        const dot = e[a]*e[b] + e[a+1]*e[b+1] + e[a+2]*e[b+2];
        const lengths = Math.hypot(e[a],e[a+1],e[a+2]) * Math.hypot(e[b],e[b+1],e[b+2]);
        if (Math.abs(dot) > 1e-7 * lengths) return true;
    }
    return false;
}

function measure(T, root) {
    const result = new T.Box3(), box = new T.Box3(), m = new T.Matrix4(), p = new T.Vector3();
    root.updateMatrixWorld(true);
    root.traverse(n => {
        if (!n.isMesh) return;
        const g = n.geometry, pos = g.attributes.position;
        if (!g.boundingBox) g.computeBoundingBox();
        for (let i = 0; i < (n.isInstancedMesh ? n.count : 1); i++) {
            if (n.isInstancedMesh) { n.getMatrixAt(i, m); m.premultiply(n.matrixWorld); }
            else m.copy(n.matrixWorld);
            if (result.containsBox(box.copy(g.boundingBox).applyMatrix4(m))) continue;
            for (let j = 0; j < pos.count; j++) result.expandByPoint(p.fromBufferAttribute(pos, j).applyMatrix4(m));
        }
    });
    return result;
}

export function batchScene(T, merge, gltf) {
    const root = gltf.scene;
    const before = measure(T, root);
    const inverse = root.matrixWorld.clone().invert();
    const fixed = protectedNodes(T, gltf);
    const protectedGeometry = new Set([...fixed].map(node => node.geometry).filter(Boolean));
    const repeated = new Map(), singles = new Map(), scheduled = [];
    const stats = { originalMeshes: 0, instancedMeshes: 0, mergedMeshes: 0, preservedMeshes: 0, boundsError: 0 };
    const identity = new T.Matrix4(), point = new T.Vector3();
    const animated = Boolean(gltf.animations?.length);
    const localBoxes = new Map();
    let triangleCount = 0;
    function legacyBounds(node, matrix) {
        const g = node.geometry;
        // Helpers.applyTransforms used to recompute a *leaf-local* AABB after
        // baking its local matrix to Float32, before its ancestors transformed it.
        if (animated || node.children.length || node.matrix.equals(identity)) return { box: g.boundingBox, matrix };
        const key = g.id + "/" + node.matrix.elements.join(",");
        let box = localBoxes.get(key);
        if (!box) {
            box = new T.Box3();
            const pos = g.attributes.position;
            for (let j = 0; j < pos.count; j++) {
                point.fromBufferAttribute(pos, j).applyMatrix4(node.matrix);
                point.set(Math.fround(point.x), Math.fround(point.y), Math.fround(point.z));
                box.expandByPoint(point);
            }
            localBoxes.set(key, box);
        }
        return { box, matrix: new T.Matrix4().multiplyMatrices(inverse, node.parent.matrixWorld) };
    }
    root.traverse(node => {
        if (!node.isMesh) return;
        stats.originalMeshes++;
        const { geometry: g, material: mat } = node;
        triangleCount += (g.index ?? g.attributes.position).count / 3;
        if (node === root || node.children.length || fixed.has(node) || node.isInstancedMesh || Array.isArray(mat) ||
            mat.transparent || mat.transmission || g.drawRange.start || Number.isFinite(g.drawRange.count) ||
            Object.keys(g.morphAttributes).length || g.attributes.position.normalized) return;
        const matrix = new T.Matrix4().multiplyMatrices(inverse, node.matrixWorld);
        if (Math.abs(matrix.determinant()) < 1e-15) return;
        const negative = matrix.determinant() < 0;
        const state = [mat.id, node.renderOrder, node.castShadow, node.receiveShadow, node.layers.mask, negative].join("/");
        const item = { node, matrix, state, negative, order: stats.originalMeshes, bounds: legacyBounds(node, matrix) };
        insert(repeated, g.id + "/" + state, item);
    });
    function output(items, instanced, cells) {
        const { node, negative } = items[0];
        // A common local origin keeps Float32 instance translations and baked
        // positions close to source precision. Put reflections on the draw node.
        const origin = new T.Vector3().setFromMatrixPosition(items[0].matrix);
        const frame = new T.Matrix4().makeScale(negative ? -1 : 1, 1, 1).setPosition(origin);
        const undo = frame.clone().invert();
        let mesh;
        if (instanced) {
            // A protected leaf may share the same primitive. Keep its UV/index buffers untouched.
            const prototype = protectedGeometry.has(node.geometry) ? node.geometry.clone() : node.geometry;
            mesh = new T.InstancedMesh(prototype, node.material, items.length);
            items.forEach((o, i) => mesh.setMatrixAt(i, new T.Matrix4().multiplyMatrices(undo, o.matrix)));
            if (triangleCount >= 1000000) {
                const local = new T.Box3(), part = new T.Box3(), matrix = new T.Matrix4();
                for (let i = 0; i < mesh.count; i++) {
                    mesh.getMatrixAt(i, matrix);
                    local.union(part.copy(mesh.geometry.boundingBox).applyMatrix4(matrix));
                }
                local.expandByScalar(Math.max(1, local.getSize(point).length()) * 1e-6);
                renderBoxes.set(mesh, local);
                const pos = mesh.geometry.attributes.position;
                physicalSources.set(mesh.geometry,{position:pos,version:(pos.data ?? pos).version});
                mesh.frustumCulled = true;
                if (cells?.size > 1) {
                    const indices = new Map(items.map((o,i) => [o,i]));
                    const blocks = [];
                    for (const cell of cells.values()) {
                        const box = new T.Box3(), ids = cell.map(o => indices.get(o));
                        for (const i of ids) {
                            mesh.getMatrixAt(i,matrix);
                            box.union(part.copy(mesh.geometry.boundingBox).applyMatrix4(matrix));
                        }
                        box.expandByScalar(Math.max(1,box.getSize(point).length()) * 1e-6);
                        blocks.push({box,ids});
                    }
                    layouts.set(mesh, blocks);
                }
            }
        } else {
            const baked = items.map(o => bake(T, o.node, new T.Matrix4().multiplyMatrices(undo, o.matrix)));
            const joined = baked.length === 1 ? baked[0] : merge(baked, false);
            if (!joined) return;
            if (joined.index && !(joined.index.array instanceof Uint32Array)) joined.setIndex(new T.Uint32BufferAttribute(joined.index.array, 1));
            joined.computeBoundingBox();
            joined.computeBoundingSphere();
            mesh = new T.Mesh(joined, node.material);
        }
        mesh.position.copy(origin);
        mesh.scale.x = negative ? -1 : 1;
        mesh.renderOrder = node.renderOrder;
        mesh.layers.mask = node.layers.mask;
        mesh.castShadow = node.castShadow;
        mesh.receiveShadow = node.receiveShadow;
        const parts = items.map(o => ({ box: o.bounds.box, matrix: new T.Matrix4().multiplyMatrices(undo, o.bounds.matrix) }));
        const box = new T.Box3();
        for (const part of parts) box.union(part.box.clone().applyMatrix4(part.matrix));
        calibration.set(mesh, { box, parts });
        scheduled.push({ mesh, items, instanced });
    }
    for (const items of repeated.values()) {
        if (items.length > 1 && !items.some(o => hasShear(o.matrix))) {
            const g = items[0].node.geometry;
            const faces = (g.index ?? g.attributes.position).count / 3 * items.length;
            if (triangleCount < 1000000 || items.length < 24 || faces < 24000) {
                output(items, true);
                continue;
            }
            // Keep neighboring instances in the same draw. Classify by center
            // only; the actual box above includes roofs/trees crossing a cell.
            const cells = new Map(), centers = new T.Box3();
            const center = g.boundingBox.getCenter(new T.Vector3());
            for (const o of items) centers.expandByPoint(point.copy(center).applyMatrix4(o.matrix));
            const step = centers.getSize(new T.Vector3()).multiplyScalar(0.25);
            for (const o of items) {
                point.copy(center).applyMatrix4(o.matrix).sub(centers.min);
                const x = Math.min(3, Math.floor(point.x / (step.x || 1)));
                const z = Math.min(3, Math.floor(point.z / (step.z || 1)));
                insert(cells, x + 4*z, o);
            }
            output(items,true,cells);
        }
        else for (const o of items) {
            const g = o.node.geometry;
            const attrs = Object.keys(g.attributes).sort().map(k => k + g.attributes[k].itemSize).join(",");
            insert(singles, o.state + "/" + attrs + "/" + Boolean(g.index), o);
        }
    }
    for (const items of singles.values()) {
        let chunk = [], vertices = 0;
        for (const o of items) {
            const n = o.node.geometry.attributes.position.count;
            if (chunk.length && vertices + n > 250000) { output(chunk, false); chunk = []; vertices = 0; }
            chunk.push(o);
            vertices += n;
        }
        if (chunk.length) output(chunk, false);
    }
    const parents = new Set();
    let replaced = 0;
    // Helpers clones a separate material per draw in traversal order. Retain
    // the first source occurrence when opaque batches share a render order.
    scheduled.sort((a, b) => a.items[0].order - b.items[0].order);
    if (!scheduled.some(draw => draw.instanced)) return null;
    const previousChildren = new Map(), originalIndices = new Map(), addedUV = new Set();
    const rememberChildren = parent => {
        if (!previousChildren.has(parent)) previousChildren.set(parent, [...parent.children]);
    };
    rememberChildren(root);
    try {
        for (const { mesh, items, instanced } of scheduled) {
            const { geometry } = mesh;
            const { position, uv } = geometry.attributes;
            // Canvas 8's sight worker expects UVs on instances and static batches.
            if (position && !uv) {
                addedUV.add(geometry);
                geometry.setAttribute("uv", new T.Float32BufferAttribute(position.count * 2, 2));
            }
            root.add(mesh);
            for (const { node } of items) {
                rememberChildren(node.parent);
                parents.add(node.parent);
                node.removeFromParent();
            }
            replaced += items.length;
            if (instanced) stats.instancedMeshes++; else stats.mergedMeshes++;
        }
        for (let parent of parents) while (parent && parent !== root && !parent.children.length && !fixed.has(parent) && parent.isGroup) {
            const next = parent.parent;
            rememberChildren(next);
            parent.removeFromParent();
            parent = next;
        }
        stats.preservedMeshes = stats.originalMeshes - replaced;
        isolateIndices(root, fixed, protectedGeometry, originalIndices);
        const after = measure(T, root);
        stats.boundsError = Math.max(...["min","max"].flatMap(k => before[k].toArray().map((x,i) => Math.abs(x-after[k].getComponent(i)))));
        stats.originalBounds = [before.min.toArray(), before.max.toArray()];
        const extent = before.getSize(new T.Vector3()).length();
        if (!Number.isFinite(stats.boundsError) || stats.boundsError > Math.max(1, extent) * 1e-5)
            throw Error("Batch bounds changed beyond Float32 tolerance");
        return stats;
    } catch (error) {
        for (const { mesh } of scheduled) mesh.removeFromParent();
        for (const [parent, children] of previousChildren) {
            parent.children = children;
            for (const child of children) child.parent = parent;
        }
        for (const [geometry, index] of originalIndices) geometry.setIndex(index);
        for (const geometry of addedUV) geometry.deleteAttribute("uv");
        throw error;
    }
}
