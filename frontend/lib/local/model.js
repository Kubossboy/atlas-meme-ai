// ATLAS's own prediction model: a gradient-boosted tree ensemble trained on
// the bot's dataset (dataset.js) by ml/train.py with LightGBM, exported as
// plain JSON, and evaluated here without any library. It returns the chance
// that a token rises 20% before it falls 15% within an hour. Nothing here
// trades; the engine and the shadow book decide what to do with the number.

const MAX_TREES = 2000;
const MAX_NODES = 400_000;

/**
 * Model JSON:
 * { kind: "atlas-gbdt", version, created_at, features: [names], base,
 *   threshold, metrics: {...}, trees: [{ f, t, l, r, v, d, m }] }
 * Node i is a leaf when l[i] === -1 (value v[i]); otherwise it compares
 * feature f[i] with threshold t[i] and goes left when x <= t. A missing value
 * goes left when d[i] === 1. m[i] is the missing rule: "n" (only null is
 * missing), "z" (null and 0 are missing), "-" (null counts as 0).
 */
export function validateModel(model) {
  if (!model || model.kind !== "atlas-gbdt") throw new Error("not an ATLAS model");
  if (!Array.isArray(model.features) || !model.features.length || !model.features.every((f) => typeof f === "string")) throw new Error("missing feature names");
  if (!Number.isFinite(model.base)) throw new Error("missing base score");
  if (!(model.threshold > 0 && model.threshold < 1)) throw new Error("threshold must be between 0 and 1");
  if (!Array.isArray(model.trees) || !model.trees.length || model.trees.length > MAX_TREES) throw new Error("bad tree count");
  let nodes = 0;
  for (const tree of model.trees) {
    const n = tree?.l?.length ?? 0;
    nodes += n;
    for (const key of ["f", "t", "l", "r", "v", "d", "m"]) if (!Array.isArray(tree[key]) || tree[key].length !== n) throw new Error(`tree field ${key} is malformed`);
    for (let i = 0; i < n; i++) {
      if (tree.l[i] === -1) {
        if (!Number.isFinite(tree.v[i])) throw new Error("bad leaf value");
        continue;
      }
      if (!(tree.l[i] > i && tree.l[i] < n && tree.r[i] > i && tree.r[i] < n)) throw new Error("bad child index");
      if (!(tree.f[i] >= 0 && tree.f[i] < model.features.length)) throw new Error("bad feature index");
    }
  }
  if (nodes > MAX_NODES) throw new Error("model too large");
  return true;
}

const isMissing = (value, rule) => value == null || Number.isNaN(value) || (rule === "z" && value === 0);

function treeValue(tree, row) {
  let i = 0;
  while (tree.l[i] !== -1) {
    let value = row[tree.f[i]];
    let left;
    if (isMissing(value, tree.m[i])) {
      if (tree.m[i] === "-") {
        value = 0;
        left = value <= tree.t[i];
      } else left = tree.d[i] === 1;
    } else left = value <= tree.t[i];
    i = left ? tree.l[i] : tree.r[i];
  }
  return tree.v[i];
}

/** Probability (0-1) for one feature object from featuresFor(). */
export function predict(model, features) {
  const row = model.features.map((name) => {
    const v = features?.[name];
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  });
  let raw = model.base;
  for (const tree of model.trees) raw += treeValue(tree, row);
  return 1 / (1 + Math.exp(-raw));
}

/** Short public description of a model (no trees). */
export function modelInfo(model) {
  if (!model) return null;
  return {
    version: model.version ?? null,
    created_at: model.created_at ?? null,
    threshold: model.threshold,
    trees: model.trees.length,
    features: model.features.length,
    metrics: model.metrics ?? {},
    notes: model.notes ?? null,
  };
}
