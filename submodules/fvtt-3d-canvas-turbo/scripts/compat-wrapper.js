export const ID = "fvtt-3d-canvas-turbo";
const installed = new WeakMap();
export const hasLibWrapper = () => !!(game.modules.get("lib-wrapper")?.active && globalThis.libWrapper?.register);

function descriptor(object, name) {
    for (let proto = object; proto; proto = Object.getPrototypeOf(proto)) {
        const value = Object.getOwnPropertyDescriptor(proto, name);
        if (value) return value;
    }
}

export function requireMutableMethod(object, name) {
    const desc = descriptor(object, name);
    if (!desc?.writable || typeof desc.value !== "function" ||
        (!Object.hasOwn(object, name) && !Object.isExtensible(object))) throw Error("Unwritable method " + name);
}

export function wrapMethod(object, name, fn, path, type = "WRAPPER") {
    if (!object || typeof object[name] !== "function") throw Error("Missing method " + (path ?? name));
    let methods = installed.get(object);
    if (!methods) installed.set(object, methods = new Map());
    if (methods.has(name)) return methods.get(name);
    let restore;
    if (path && hasLibWrapper()) {
        libWrapper.register(ID, path, fn, type);
        restore = () => libWrapper.unregister(ID, path);
    } else {
        const own = Object.getOwnPropertyDescriptor(object, name);
        const desc = own ?? descriptor(Object.getPrototypeOf(object), name);
        if (!desc?.writable || (!own && !Object.isExtensible(object))) throw Error("Unwritable method " + name);
        const original = desc.value;
        function wrapped(...args) {
            const next = (...values) => Reflect.apply(original, this, values);
            return Reflect.apply(fn, this, [next, ...args]);
        }
        Object.defineProperty(object, name, own ? { ...own, value: wrapped } :
            { configurable: true, writable: true, enumerable: desc.enumerable, value: wrapped });
        restore = () => {
            // Another module may already have chained its own wrapper above this one.
            if (Object.getOwnPropertyDescriptor(object, name)?.value !== wrapped) return false;
            if (own) Object.defineProperty(object, name, own);
            else delete object[name];
        };
    }
    const undo = () => {
        if (methods.get(name) !== undo || restore() === false) return false;
        methods.delete(name);
        return true;
    };
    methods.set(name, undo);
    return undo;
}

export function wrapPath(path, fn, type) {
    const keys = path.split(".");
    const name = keys.pop();
    const owner = keys.reduce((value, key) => value?.[key], globalThis);
    return wrapMethod(owner, name, fn, path, type);
}

