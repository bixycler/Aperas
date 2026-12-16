#!/usr/bin/env node
// The command `aperas` of the npm package when the binary of the platform is not there (a platform with no package of its own, or an install run with `--ignore-scripts`): it runs the Node CLI.
// With a platform package installed, `install.js` replaces this file with the binary of the platform.
import '../dist/aperas.js';
