// Replaces build with build-next, which vite builds into, so the server never serves a half-written build.
import { existsSync, renameSync, rmSync } from "fs";

rmSync("build-old", { recursive: true, force: true });
if (existsSync("build")) {
    renameSync("build", "build-old");
}
renameSync("build-next", "build");
rmSync("build-old", { recursive: true, force: true });
