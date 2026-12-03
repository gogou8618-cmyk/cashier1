/**
 * Copyright 2018 Google Inc. All Rights Reserved.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

// If the loader is already loaded, just stop.
if (!self.define) {
  let registry = {};

  // Used for `eval` and `importScripts` where we can't get script URL by other means.
  // In both cases, it's safe to use a global var because those functions are synchronous.
  let nextDefineUri;

  const singleRequire = (uri, parentUri) => {
    uri = new URL(uri + ".js", parentUri).href;
    return registry[uri] || (
      
        new Promise(resolve => {
          if ("document" in self) {
            const script = document.createElement("script");
            script.src = uri;
            script.onload = resolve;
            document.head.appendChild(script);
          } else {
            nextDefineUri = uri;
            importScripts(uri);
            resolve();
          }
        })
      
      .then(() => {
        let promise = registry[uri];
        if (!promise) {
          throw new Error(`Module ${uri} didn’t register its module`);
        }
        return promise;
      })
    );
  };

  self.define = (depsNames, factory) => {
    const uri = nextDefineUri || ("document" in self ? document.currentScript.src : "") || location.href;
    if (registry[uri]) {
      // Module is already loading or loaded.
      return;
    }
    let exports = {};
    const require = depUri => singleRequire(depUri, uri);
    const specialDeps = {
      module: { uri },
      exports,
      require
    };
    registry[uri] = Promise.all(depsNames.map(
      depName => specialDeps[depName] || require(depName)
    )).then(deps => {
      factory(...deps);
      return exports;
    });
  };
}
define(['./workbox-7e5eb42b'], (function (workbox) { 'use strict';

  self.skipWaiting();
  workbox.clientsClaim();
  /**
   * The precacheAndRoute() method efficiently caches and responds to
   * requests for URLs in the manifest.
   * See https://goo.gl/S9QRab
   */
  workbox.precacheAndRoute([{
    "url": "pwa-maskable-512x512.png",
    "revision": "a4446ba1be391b9d6104006a4bd6c558"
  }, {
    "url": "pwa-512x512.png",
    "revision": "761b27555e7953e9e36aa0340a322ae0"
  }, {
    "url": "pwa-192x192.png",
    "revision": "46e5d54bcdcdc5e725b48bcab4eb7fcb"
  }, {
    "url": "index.html",
    "revision": "6db8215d1fb5c7e380fedff1c00a787c"
  }, {
    "url": "cashier-gold-logo.png",
    "revision": "0ea48dfba5366a52703505ff775a20b4"
  }, {
    "url": "apple-touch-icon.png",
    "revision": "cd160e14a45620fdc614e438a13bfbbf"
  }, {
    "url": "assets/workbox-window.prod.es5-BBnX5xw4.js",
    "revision": null
  }, {
    "url": "assets/index-BOGymyiR.css",
    "revision": null
  }, {
    "url": "assets/index-B8gF3yNf.js",
    "revision": null
  }, {
    "url": "assets/aistudio/image_fe5f409a.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_d256013e.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_95fe1734.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_8ca7522f.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_455bf94a.png",
    "revision": null
  }, {
    "url": "assets/aistudio/image_1e00b66b.png",
    "revision": null
  }, {
    "url": "apple-touch-icon.png",
    "revision": "cd160e14a45620fdc614e438a13bfbbf"
  }, {
    "url": "cashier-gold-logo.png",
    "revision": "0ea48dfba5366a52703505ff775a20b4"
  }, {
    "url": "pwa-192x192.png",
    "revision": "46e5d54bcdcdc5e725b48bcab4eb7fcb"
  }, {
    "url": "pwa-512x512.png",
    "revision": "761b27555e7953e9e36aa0340a322ae0"
  }, {
    "url": "pwa-maskable-512x512.png",
    "revision": "a4446ba1be391b9d6104006a4bd6c558"
  }, {
    "url": "manifest.webmanifest",
    "revision": "87682b34fff2b7b35366de8688a83e94"
  }], {});
  workbox.cleanupOutdatedCaches();
  workbox.registerRoute(new workbox.NavigationRoute(workbox.createHandlerBoundToURL("index.html"), {
    denylist: [/^\/api\//, /^\/health$/]
  }));

}));
