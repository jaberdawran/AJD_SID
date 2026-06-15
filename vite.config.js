import { defineConfig } from "vite";
import { viteStaticCopy } from "vite-plugin-static-copy";

const cesiumSource = "node_modules/cesium/Build/Cesium";
const cesiumSourceSegments = cesiumSource.split("/").length;
const cesiumBaseUrl = "cesiumStatic";

// https://vitejs.dev/config/
export default defineConfig({
  // IMPORTANT: Change 'twin-unterturkheim' to your actual GitHub repository name
  base: "/twin-unterturkheim/",
  define: {
    CESIUM_BASE_URL: JSON.stringify(`./${cesiumBaseUrl}`),
  },
  plugins: [
    viteStaticCopy({
      targets: [
        { src: `${cesiumSource}/ThirdParty/**/*`, dest: cesiumBaseUrl, rename: { stripBase: cesiumSourceSegments } },
        { src: `${cesiumSource}/Workers/**/*`,    dest: cesiumBaseUrl, rename: { stripBase: cesiumSourceSegments } },
        { src: `${cesiumSource}/Assets/**/*`,     dest: cesiumBaseUrl, rename: { stripBase: cesiumSourceSegments } },
        { src: `${cesiumSource}/Widgets/**/*`,    dest: cesiumBaseUrl, rename: { stripBase: cesiumSourceSegments } },
      ],
    }),
  ],
});
