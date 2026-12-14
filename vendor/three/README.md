# Vendored Three.js

Three.js **0.187.0** is bundled here so the 3D world view works with no internet
connection. The files are the unmodified upstream ES modules:

| File | Upstream path |
|---|---|
| `three.module.js` | `three@0.187.0/build/three.module.js` |
| `addons/controls/OrbitControls.js` | `three@0.187.0/examples/jsm/controls/OrbitControls.js` |
| `addons/environments/RoomEnvironment.js` | `three@0.187.0/examples/jsm/environments/RoomEnvironment.js` |

`index.html` maps the bare specifiers `three` and `three/addons/` to these files
through an import map, and `src/scene3d.js` imports them as `three` and
`three/addons/controls/OrbitControls.js`.

Three.js is MIT licensed; see `LICENSE` in the repository root and the license
header inside each file. To update, download the same three files from a newer
release and keep the directory layout unchanged.
