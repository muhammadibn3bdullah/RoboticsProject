# Vendored Three.js

Three.js **0.187.0** is bundled here so the 3D world view works with no internet
connection. The files are the unmodified upstream ES modules:

| File | Upstream path |
|---|---|
| `three.module.js` | `three@0.187.0/build/three.module.js` |
| `addons/controls/OrbitControls.js` | `three@0.187.0/examples/jsm/controls/OrbitControls.js` |
| `addons/environments/RoomEnvironment.js` | `three@0.187.0/examples/jsm/environments/RoomEnvironment.js` |
| `three.core.js` | `three@0.187.0/build/three.core.js` (imported by `three.module.js`) |
| `LICENSE` | `three@0.187.0/LICENSE` (MIT) |

`index.html` maps the bare specifiers `three` and `three/addons/` to these files
through an import map, and `src/scene3d.js` imports them as `three` and
`three/addons/controls/OrbitControls.js`.

## Provenance

The files were taken from the published npm package `three@0.187.0` and are
byte-identical to it. Verify with:

```bash
curl -fsSL https://registry.npmjs.org/three/-/three-0.187.0.tgz -o three.tgz
tar -xzf three.tgz package/build/three.module.js package/build/three.core.js \
  package/examples/jsm/controls/OrbitControls.js \
  package/examples/jsm/environments/RoomEnvironment.js package/LICENSE
sha256sum package/build/three.module.js package/build/three.core.js \
  package/examples/jsm/controls/OrbitControls.js \
  package/examples/jsm/environments/RoomEnvironment.js
```

Expected SHA-256:

| File | SHA-256 |
|---|---|
| `three.module.js` | `104f56145899722094556490d787aae0617cc2fc3382f31df02d724ea1aee341` |
| `three.core.js` | `613e370f76638fdef83926642bf256dc9615684922de1ce1f63a8583e5d78578` |
| `addons/controls/OrbitControls.js` | `e7fca2fe9e7670a828af9b28084669a5909445b7f36f1f26cee9bf8f2961c32c` |
| `addons/environments/RoomEnvironment.js` | `55f466192cc84298755a424c5e040345006b2ee1455589b3b54126c2ea4123f4` |

Three.js is MIT licensed: `vendor/three/LICENSE` is the upstream license file,
and each JavaScript file keeps its own license header. The repository's own
`LICENSE` covers the project code. To update, download the same files from a
newer release and keep the directory layout unchanged.
