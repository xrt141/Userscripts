// ==UserScript==
    // @name        Luminance Direct Thumbnails+
    // @version     2.9.4
    // @include     /https?://www\.empornium\.(is|sx)/*
    // @include     /https?://www\.happyfappy\.net/*
    // @include     /https?://femdomcult\.org/*
    // @include     /https?://www\.cheggit\.me/torrents\.php.*/
    // @exclude     /https?://www\.cheggit\.me/torrents\.php\?id.*/
    // @include     /https?://www\.cheggit\.me/user\.php.*/
    // @include     /https?://kufirc.com/
    // @license     MIT
    // @require     https://code.jquery.com/jquery-3.7.1.min.js
    // @grant       GM_addStyle
    // @grant       GM_xmlhttpRequest
    // @grant       GM_getValue
    // @grant       GM_setValue
    // @connect     hamsterimg.net
    // @connect     imgbox.com
    // @connect     empornium.is
    // @connect     *.empornium.sx
    // @connect     imagebam.com
    // @connect     i.kek.sh
    // @connect     *
    // @downloadURL https://github.com/xrt141/Userscripts/raw/refs/heads/main/Luminance%20Direct%20Thumbnails+.user.js
    // @updateURL   https://github.com/xrt141/Userscripts/raw/refs/heads/main/Luminance%20Direct%20Thumbnails+.user.js
    // ==/UserScript==

/* ========================================================================================
   Luminance Direct Thumbnails+ - Forked from Whatcd Gazelle Direct Thumbnails 12.x?
   ======================================================================================== */


    "use strict";

    (function () {
        var max_image_size = 250;
        var replace_categories = true;
        var remove_categories = false;
        var custom_category_overlay = true; // NEW: Custom styled category overlay
        var image_size = "Medium"; // allowed: "Thumbnail" | "Medium" | "Full
        var preserve_animated_images = true; // Will not change urls to MD or TH if they are GIF or WEBP
        var disable_site_hover_images = true; // removes the sites own images on hover. (Reduces image host calls and reduces throttling)
        var max_retry_attempts = 10; //Retry attempts for failed images
        var retry_delay_ms = 1000; // Image Retry Delay MS
        var blacklisted_domains = ['hamster.is', 'example.com']; // Do not load images from these domains
        var blocked_placeholder_scale = 0.25; // 0.5 => half size, change to 0.4, 0.75, etc.
        var sequential_load = true; // set false to revert to old lazy-in-viewport behavior
        var sequential_load_delay_ms = 300;
        // NEW: Sequential+ concurrency: number of images to actively load in parallel when sequential mode is enabled.
        // Set to 1 for classic single-worker sequential behavior, >1 enables "Sequential+".
        var concurrent_active_loads = 8;
        // Per-hostname cap. This only exists to stop ONE slow host from eating every worker
        // on mixed-host pages. Most sites use a single host, so setting this too low just
        // throttles everything -- keep it at or near the global cap unless a host is
        // actively rate-limiting you.
        var per_host_concurrent_loads = 6;
        // Exponential backoff: delay = retry_delay_ms * 2^(attempt-1), capped below.
        var retry_backoff_multiplier = 2;
        var retry_backoff_max_ms = 10000;

        var auto_refresh_failed_after_ms = 2500; // auto-refresh failed/stalled thumbs ~2.5s after first pass
        var stall_timeout_ms = 4000; // mark as "stalled" if not loaded by this time (ms)
        // NEW: Blob fetch fallback
        var blob_fetch_hosts = ['hamsterimg.net', 'i.kek.sh']; // only these domains use Blob fallback
        var blob_fetch_on_error = true; // switch to Blob on <img> error
        var blob_fetch_on_stall = true; // switch to Blob when watchdog marks tn-stalled
        var referrer_hosts = '';

        var debug_logging = true;

        // NEW: Image caching settings
        var enable_image_caching = true; // enable/disable IndexedDB image caching
        var max_cached_images = 100; // maximum number of images to cache
        // Route cacheable images through GM_xmlhttpRequest and store the raw Blob.
        // TRADEOFF: this is the only way caching works for cross-origin hosts (canvas
        // readback is tainted), BUT it is slower per image -- the request goes through the
        // extension bridge instead of the browser's native image pipeline, and it bypasses
        // the browser's own HTTP cache. Only worth enabling if you revisit the same pages.
        var cache_via_blob = false;



        var host_rewrites = [
            { from: 'domain1.is', to: 'domain2.net', subdomains: true, force_https: false },
            { from: 'hamster.is', to: 'hamsterimg.net', subdomains: true, force_https: false }
        ];

        // Load persisted settings (GM_getValue if available, else localStorage) and override defaults
        function loadPersistedLDTSettings() {
            const hasGM = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';
            window.ldt_persistence_source = hasGM ? 'GM' : 'localStorage';

            const getRaw = (key, def) => {
                try {
                    if (hasGM) return GM_getValue(key, def);
                    const v = localStorage.getItem(key);
                    return v === null ? def : v;
                } catch (e) { return def; }
            };
            const boolVal = (key, def) => {
                const v = getRaw(key, def);
                return v === true || v === 'true' || v === 1 || v === '1';
            };
            try {
                // Numeric and string values
                const p_max_image_size = Number(getRaw('ldt_max_thumb', max_image_size)) || max_image_size;
                const p_image_size = String(getRaw('ldt_image_size', image_size)) || image_size;
                // Boolean flags
                const p_preserve_animated = boolVal('ldt_preserve_animated', preserve_animated_images);
                const p_disable_site_hover = boolVal('ldt_disable_site_hover', disable_site_hover_images);
                const p_replace_categories = boolVal('ldt_replace_categories', replace_categories);
                const p_remove_categories = boolVal('ldt_remove_categories', remove_categories);
                const p_custom_category_overlay = boolVal('ldt_custom_category_overlay', custom_category_overlay);
                // Retry/timing
                const p_max_retry_attempts = Number(getRaw('ldt_max_retry_attempts', max_retry_attempts)) || max_retry_attempts;
                const p_retry_delay_ms = Number(getRaw('ldt_retry_delay_ms', retry_delay_ms)) || retry_delay_ms;
                // Sequential mode (string or legacy boolean fallback)
                let p_sequential_mode = getRaw('ldt_sequential_mode', null);
                p_sequential_mode = p_sequential_mode ? String(p_sequential_mode) : (boolVal('ldt_sequential_load', sequential_load) ? 'sequential' : 'off');
                // Concurrent setting for Sequential+
                let p_concurrent_active_loads = Number(getRaw('ldt_concurrent_active_loads', concurrent_active_loads));
                if (!Number.isFinite(p_concurrent_active_loads) || p_concurrent_active_loads < 1) p_concurrent_active_loads = concurrent_active_loads || 1;
                const p_sequential_load_delay_ms = Number(getRaw('ldt_sequential_load_delay_ms', sequential_load_delay_ms)) || sequential_load_delay_ms;
                const p_auto_refresh_failed_after_ms = Number(getRaw('ldt_auto_refresh_failed_after_ms', auto_refresh_failed_after_ms)) || auto_refresh_failed_after_ms;
                const p_stall_timeout_ms = Number(getRaw('ldt_stall_timeout_ms', stall_timeout_ms)) || stall_timeout_ms;
                const p_debug_logging = boolVal('ldt_debug_logging', debug_logging);
                const p_enable_image_caching = boolVal('ldt_enable_image_caching', enable_image_caching);
                const p_max_cached_images = Number(getRaw('ldt_max_cached_images', max_cached_images)) || max_cached_images;
                const p_cache_via_blob = boolVal('ldt_cache_via_blob', cache_via_blob);
                const p_referrer_hosts = String(getRaw('ldt_referrer_hosts', referrer_hosts));
                let p_per_host_concurrent_loads = Number(getRaw('ldt_per_host_concurrent_loads', per_host_concurrent_loads));
                if (!Number.isFinite(p_per_host_concurrent_loads) || p_per_host_concurrent_loads < 1) p_per_host_concurrent_loads = per_host_concurrent_loads;
                const p_retry_backoff_multiplier = Number(getRaw('ldt_retry_backoff_multiplier', retry_backoff_multiplier)) || retry_backoff_multiplier;
                const p_retry_backoff_max_ms = Number(getRaw('ldt_retry_backoff_max_ms', retry_backoff_max_ms)) || retry_backoff_max_ms;

                // Apply overrides to the local defaults
                max_image_size = p_max_image_size;
                image_size = p_image_size;
                preserve_animated_images = p_preserve_animated;
                disable_site_hover_images = p_disable_site_hover;
                replace_categories = p_replace_categories;
                remove_categories = p_remove_categories;
                custom_category_overlay = p_custom_category_overlay;
                max_retry_attempts = p_max_retry_attempts;
                retry_delay_ms = p_retry_delay_ms;
                sequential_load_delay_ms = p_sequential_load_delay_ms;
                auto_refresh_failed_after_ms = p_auto_refresh_failed_after_ms;
                stall_timeout_ms = p_stall_timeout_ms;
                debug_logging = p_debug_logging;
                window.debug_logging = debug_logging;
                enable_image_caching = p_enable_image_caching;
                max_cached_images = p_max_cached_images;
                cache_via_blob = p_cache_via_blob;
                referrer_hosts = p_referrer_hosts;
                per_host_concurrent_loads = Math.max(1, Math.floor(p_per_host_concurrent_loads));
                retry_backoff_multiplier = Math.max(1, p_retry_backoff_multiplier);
                retry_backoff_max_ms = Math.max(0, p_retry_backoff_max_ms);

                // Map the string mode into the boolean and concurrency globals used by the rest of the script
                switch (String(p_sequential_mode).toLowerCase()) {
                    case 'off':
                    case 'lazy':
                        sequential_load = false;
                        // keep concurrent_active_loads unchanged
                        break;
                    case 'sequential':
                        sequential_load = true;
                        concurrent_active_loads = 1;
                        break;
                    case 'sequential_plus':
                    case 'sequential+':
                        sequential_load = true;
                        concurrent_active_loads = Math.max(1, Math.floor(p_concurrent_active_loads));
                        break;
                    default:
                        // Unknown value: fallback to legacy boolean key
                        sequential_load = boolVal('ldt_sequential_load', sequential_load);
                        break;
                }

                // Debug output block listing the effective settings; controlled by debug flag
                if (window.ldtDebugLog) {
                    try {
                        const dbgLog = window.ldtDebugLog;
                        dbgLog('settings', '--- Effective Settings Start ---');
                        dbgLog('settings', 'persistence source = ' + window.ldt_persistence_source);
                        dbgLog('settings', 'max_image_size: ' + max_image_size);
                        dbgLog('settings', 'image_size: ' + image_size);
                        dbgLog('settings', 'preserve_animated_images: ' + preserve_animated_images);
                        dbgLog('settings', 'disable_site_hover_images: ' + disable_site_hover_images);
                        dbgLog('settings', 'replace_categories: ' + replace_categories);
                        dbgLog('settings', 'remove_categories: ' + remove_categories);
                        dbgLog('settings', 'max_retry_attempts: ' + max_retry_attempts);
                        dbgLog('settings', 'retry_delay_ms: ' + retry_delay_ms);
                        dbgLog('settings', 'sequential_mode: ' + p_sequential_mode);
                        dbgLog('settings', 'concurrent_active_loads: ' + concurrent_active_loads);
                        dbgLog('settings', 'sequential_load_delay_ms: ' + sequential_load_delay_ms);
                        dbgLog('settings', 'auto_refresh_failed_after_ms: ' + auto_refresh_failed_after_ms);
                        dbgLog('settings', 'stall_timeout_ms: ' + stall_timeout_ms);
                        dbgLog('settings', 'enable_image_caching: ' + enable_image_caching);
                        dbgLog('settings', 'max_cached_images: ' + max_cached_images);
                        dbgLog('settings', 'cache_via_blob: ' + cache_via_blob);
                        dbgLog('settings', 'referrer_hosts: ' + referrer_hosts);
                        dbgLog('settings', 'per_host_concurrent_loads: ' + per_host_concurrent_loads);
                        dbgLog('settings', 'retry_backoff_multiplier: ' + retry_backoff_multiplier);
                        dbgLog('settings', 'retry_backoff_max_ms: ' + retry_backoff_max_ms);
                        dbgLog('settings', '--- Effective Settings End ---');
                    } catch (e) { /* ignore */ }
                }
            } catch (e) { /* ignore persistence read failures */ }
        }



        // --- Hover Image Disabler---
        function installHoverImageDisabler() {
            if (!disable_site_hover_images) return;

            const HOVER_SELECTORS = [
                '.tooltip', '.hover', '.preview', '.bubble', '.popup',
                '#tooltip', '[class*="hover"]', '[class*="tooltip"]', '[id*="tooltip"]'
            ];
            const HOVER_SELECTOR_STR = HOVER_SELECTORS.join(',');

            function isHoverContainer(node) {
                if (!node || node.nodeType !== 1) return false;
                const el = node;
                if (el.matches(HOVER_SELECTOR_STR)) return true;
                // Walk up ancestors to catch nested structures. getComputedStyle is a forced
                // style resolve, so only pay for it on elements that are actually positioned.
                for (let p = el, i = 0; i < 4 && p; i++, p = p.parentElement) {
                    if (p.matches(HOVER_SELECTOR_STR)) return true;
                    const inline = p.style;
                    if (!inline || (inline.position !== 'absolute' && inline.position !== 'fixed' && !inline.zIndex)) continue;
                    const style = getComputedStyle(p);
                    if ((style.position === 'absolute' || style.position === 'fixed') && parseInt(style.zIndex || '0', 10) >= 1000) return true;
                }
                return false;
            }

            function neutralizeImages(root) {
                root.querySelectorAll('img[src]:not(.tn-controlled)').forEach(img => {
                    const url = img.getAttribute('src');
                    if (url) {
                        img.setAttribute('data-src', url);
                        img.removeAttribute('src');
                    }
                });
            }

            const mo = new MutationObserver(mutations => {
                for (const m of mutations) {
                    for (const node of m.addedNodes) {
                        if (node.nodeType !== 1) continue;
                        const el = node;
                        // Cheap check first; querySelector over a large subtree is expensive.
                        if (el.matches(HOVER_SELECTOR_STR) || isHoverContainer(el)) {
                            neutralizeImages(el);
                        } else if (el.firstElementChild && el.querySelector(HOVER_SELECTOR_STR)) {
                            neutralizeImages(el);
                        }
                    }
                    if (m.type === 'attributes' && m.target && isHoverContainer(m.target)) {
                        neutralizeImages(m.target);
                    }
                }
            });

            const startObserving = () => mo.observe(document.body || document.documentElement, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['class', 'id', 'style']
            });
            if (document.body) startObserving();
            else document.addEventListener('DOMContentLoaded', startObserving, { once: true });
        }


        // --- DEBUG SETTINGS SYSTEM ---
        // Cached in memory: this used to hit GM_getValue + JSON.parse on EVERY log line,
        // which is thousands of parses on a full torrent page.
        let _debugSettingsCache = null;
        const getDebugSettings = () => {
            if (_debugSettingsCache) return _debugSettingsCache;
            const hasGM = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';
            const key = 'ldt-debug-settings';
            const defaults = {
                debugSettings: true,
                debugLoading: true,
                debugCaching: true,
                debugNetwork: true,
                debugErrors: true
            };
            try {
                const stored = hasGM ? GM_getValue(key) : localStorage.getItem(key);
                _debugSettingsCache = stored ? Object.assign({}, defaults, JSON.parse(String(stored))) : defaults;
            } catch (e) {
                console.error('[LDT] Failed to read debug settings:', e);
                _debugSettingsCache = defaults;
            }
            return _debugSettingsCache;
        };
        const saveDebugSettings = (settings, enabled) => {
            const hasGM = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';
            const key = 'ldt-debug-settings';
            const val = JSON.stringify(settings);
            if (hasGM) {
                GM_setValue(key, val);
                GM_setValue('ldt_debug_logging', enabled);
            } else {
                localStorage.setItem(key, val);
                localStorage.setItem('ldt_debug_logging', String(enabled));
            }
            _debugSettingsCache = settings;
            debug_logging = enabled;
            window.debug_logging = enabled;
        };

        // --- DEBUG LOGGER (inside the IIFE) ---
        const ldtDebugLog = (category, message) => {
            if (!debug_logging) return;
            const settings = getDebugSettings();
            const categoryMap = {
                'settings': 'debugSettings',
                'loading': 'debugLoading',
                'caching': 'debugCaching',
                'network': 'debugNetwork',
                'error': 'debugErrors'
            };
            const key = categoryMap[category] || 'debugSettings';
            if (settings[key]) {
                console.log('[LDT] ' + message);
            }
        };
        const dbg = (line) => { ldtDebugLog('loading', line); };
        const isSingleWorkerSeq = () => {
            const inst = window.lazyThumbsInstance;
            return inst && inst.sequential_load && (typeof inst.concurrent_limit !== 'number' || inst.concurrent_limit <= 1);
        };
        function logBegin(url) {
            if (isSingleWorkerSeq()) { dbg(''); dbg('=========================================='); }
            dbg('--- Begin Loading image: ' + url);
        }
        function logFinish(url) {
            dbg('--- Finished loading image: ' + url);
            if (isSingleWorkerSeq()) { dbg('=========================================='); dbg(''); }
        }
        const logWait = (ms) => dbg('----- Waiting ' + ms + 'ms');
        const logTimeout = (url) => dbg('----- Timeout expired Image Stalled. ' + url);
        const logRetry = (n, url) => dbg('----- Retry #' + n + ' Image ' + url);
        const logSkip = (msg) => dbg('----- ' + msg);



        // Expose to the rest of the script (LazyThumbnails is declared outside the IIFE)
        window.getDebugSettings = getDebugSettings;
        window.saveDebugSettings = saveDebugSettings;
        window.ldtDebugLog = ldtDebugLog;
        window.logBegin = logBegin;
        window.logFinish = logFinish;
        window.logWait = logWait;
        window.logTimeout= logTimeout;
        window.logRetry = logRetry;
        window.logSkip = logSkip;

        loadPersistedLDTSettings();
        installHoverImageDisabler();

        var backend = create_backend(replace_categories);
        window.lazyThumbsInstance = new LazyThumbnails(
             new ProgressBar(),
             backend,
             image_size,
             preserve_animated_images,
             replace_categories,
             remove_categories,
             custom_category_overlay,
             max_image_size,
             max_retry_attempts,
             retry_delay_ms,
             blacklisted_domains,
             blocked_placeholder_scale,
             sequential_load,
             sequential_load_delay_ms,
             concurrent_active_loads,
             host_rewrites,
             auto_refresh_failed_after_ms,
             stall_timeout_ms,
             blob_fetch_hosts,
             blob_fetch_on_error,
             blob_fetch_on_stall,
             enable_image_caching,
             max_cached_images,
             cache_via_blob,
             per_host_concurrent_loads,
             retry_backoff_multiplier,
             retry_backoff_max_ms,
             parseReferrerHosts(referrer_hosts)
         );

        // Initialize lightbox for full-size image viewing
        (function initializeLightbox() {
            // Check if feature is enabled
            const enabled = (() => {
                const hasGM = typeof GM_getValue === 'function';
                const key = 'ldt_enable_fullsize_on_hover';
                try {
                    const v = hasGM ? GM_getValue(key, true) : (localStorage.getItem(key) ?? 'true');
                    return v === true || v === 'true' || v === 1 || v === '1';
                } catch (e) { return true; }
            })();

            if (!enabled) return;

            const lightboxHTML = '<div id="tn-lightbox"><img id="tn-lightbox-img" src="" alt="" /></div>';
            document.body.insertAdjacentHTML('beforeend', lightboxHTML);

            const lightbox = document.getElementById('tn-lightbox');
            const lightboxImg = document.getElementById('tn-lightbox-img');
            let closeTimeoutId = null;
            let currentWrap = null;

            // Close lightbox when clicking on it (the semi-transparent background)
            lightbox.addEventListener('click', (e) => {
                if (e.target === lightbox) {
                    closeLightbox();
                }
            });

            // Close lightbox on escape key
            document.addEventListener('keydown', (e) => {
                if (e.key === 'Escape' && lightbox.classList.contains('visible')) {
                    closeLightbox();
                }
            });

            function closeLightbox() {
                if (closeTimeoutId) clearTimeout(closeTimeoutId);
                closeTimeoutId = null;
                lightbox.classList.remove('visible');
                lightboxImg.src = '';
                currentWrap = null;
            }

            // Set up magnifying glass icons for images
            const observer = new MutationObserver(() => {
                document.querySelectorAll('.tn-img-wrap img:not([data-lightbox-initialized])').forEach(img => {
                    img.setAttribute('data-lightbox-initialized', 'true');
                    const wrap = img.closest('.tn-img-wrap');
                    if (!wrap) return;

                    // Create magnifying glass icon
                    const icon = document.createElement('div');
                    icon.className = 'tn-magnify-icon';
                    let showTimeoutId = null;

                    // Show lightbox on icon hover
                    icon.addEventListener('mouseenter', () => {
                        if (closeTimeoutId) clearTimeout(closeTimeoutId);
                        closeTimeoutId = null;
                        
                        // Delay showing the lightbox to prevent accidental triggers
                        showTimeoutId = setTimeout(() => {
                            currentWrap = wrap;
                            lightboxImg.referrerPolicy = img.referrerPolicy;
                            lightboxImg.src = img.src;
                            lightbox.classList.add('visible');
                            
                            // Start tracking mouse movement
                            const trackMouse = (e) => {
                                const rect = icon.getBoundingClientRect();
                                const isOverIcon = (e.clientX >= rect.left && e.clientX <= rect.right &&
                                                  e.clientY >= rect.top && e.clientY <= rect.bottom);
                                
                                if (!isOverIcon) {
                                    if (closeTimeoutId) clearTimeout(closeTimeoutId);
                                    closeTimeoutId = setTimeout(() => {
                                        closeLightbox();
                                    }, 300);
                                    document.removeEventListener('mousemove', trackMouse);
                                }
                            };
                            document.addEventListener('mousemove', trackMouse);
                            
                            // Store reference so we can remove it later
                            icon.dataset.trackMouseFn = trackMouse;
                        }, 500);
                    });

                    // Cancel the show delay if mouse leaves the icon before it triggers
                    icon.addEventListener('mouseleave', () => {
                        if (showTimeoutId) {
                            clearTimeout(showTimeoutId);
                            showTimeoutId = null;
                        }
                    });

                    wrap.appendChild(icon);
                });
            });

            observer.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: false
            });
        })();



    })();



    (function addThumbnailRefreshButton() {
        const btn = document.createElement('button');
        btn.textContent = '🔁 Refresh TN';
        Object.assign(btn.style, {
            position: 'fixed',
            bottom: '20px',
            left: '20px',
            zIndex: '9999',
            padding: '5px 5px',
            backgroundColor: '#007bff',
            color: '#fff',
            border: 'none',
            borderRadius: '5px',
            cursor: 'pointer',
            fontSize: '14px',
            boxShadow: '0 2px 6px rgba(0,0,0,0.3)'
        });



        btn.addEventListener('click', () => {
            const instance = window.lazyThumbsInstance;
            if (!instance) return;

            // Debug log for manual refresh invocation
            if (window.ldtDebugLog) {
                window.ldtDebugLog('settings', 'Manual refresh requested by user (Refresh TN button)');
            }

            instance.images.forEach($img => {
                const src = $img.data('src');
                const isBlocked = instance.isBlacklisted(src);

                // If an image is already loaded and displaying, don't relaunch it.
                const el = $img[0];
                const naturalOK = (el && el.complete && el.naturalWidth > 0) || $img.data('loaded');
                if (naturalOK) {
                    // Ensure no dangling handlers; keep it as-is
                    $img.off('error.lazyRetry load.lazyRetry');
                    $img.data('isLoading', false);
                    return;
                }

                // Full reset — clear ALL in-flight state so stuck/spinning images can restart
                instance.clearImageState($img);  // cancels stall timers, removes spinner/classes
                $img.data('retryCount', 0)
                    .removeClass('tn-failed tn-blocked tn-stalled')
                    .off('error.lazyRetry load.lazyRetry')
                    .data('isLoading', false)
                    .removeData('loaded')
                    .removeData('doneFired')          // critical: allows a fresh completion signal
                    .removeData('blobFetchInFlight')  // critical: unblocks _fetchImageAsBlob guard
                    .removeData('blobTried')
                    .removeData('scrapedOnce')
                    .removeData('first404Done');      // allow 404-fallback logic to retry fresh

                if (isBlocked) {
                    const ph = instance.block_placeholder_data_uri(instance.max_image_size);
                    $img.prop('src', ph).addClass('tn-blocked');
                } else if (src) {
                    // Relaunch through normal show flow (handlers + guards attach)
                    instance.show_img($img);
                }
            });



            if (!instance.sequential_load) {
                instance.attach_scroll_event();
            } else {
                instance.detach_scroll_event();
            }
            instance.load_next_image(true);

        });



        document.body.appendChild(btn);
    })();


    GM_addStyle(`
        #major_stats_left { display: inline-block; position}
        #userinfo_username li ul {right:0; left:auto;}
        .small-category { vertical-align: top !important; }
        .overlay-category td > div[title],
        .overlay-category .cats_col  > div,
        .overlay-category .cats_cols > div { position: absolute; overflow: hidden; z-index: 1000; }
        .overlay-category-small td > div[title],
        .overlay-category-small .cats_col  > div,
        .overlay-category-small .cats_cols > div { width: 11px; z-index: 1000; }
        .remove-category td > div[title],
        .remove-category .cats_col  > div,
        .remove-category .cats_cols > div { display: none; }
        /* Custom category overlay styling */
        .custom-category-overlay td > div[title],
        .custom-category-overlay .cats_col  > div,
        .custom-category-overlay .cats_cols > div {
            position: absolute;
            overflow: hidden;
            z-index: 1000;
            background: rgba(0, 0, 0, 0.8) !important;
            color: #fff !important;
            font-size: 12px !important;
            font-weight: normal !important;
            padding: 2px 4px !important;
            border-radius: 0 !important;
            border: none !important;
            text-shadow: none !important;
            letter-spacing: normal !important;
            border-radius: 4px !important;
        }
        /* detail page override: use relative positioning when inside #details_top */
        #details_top .custom-category-overlay td > div[title],
        #details_top .custom-category-overlay .cats_col > div,
        #details_top .custom-category-overlay .cats_cols > div {
            position: relative !important;
        }
        .custom-category-overlay-small td > div[title],
        .custom-category-overlay-small .cats_col  > div,
        .custom-category-overlay-small .cats_cols > div {
            width: auto !important;
        }
        /* Loading states */
        .tn-blocked { opacity: 0.5; filter: grayscale(1); }
        .tn-stalled { opacity: 0.5; }

        /* Image wrapper for spinner overlay */
        .tn-img-wrap {
            position: relative;
            display: inline-block;
            vertical-align: top;
            background: #1a1a1a;
        }
        .tn-img-wrap img {
            display: block;
        }
        /* Hide img element while loading (class-based, not :has()) */
        .tn-img-wrap.tn-loading img {
            visibility: hidden;
        }
        /* ...unless the decoder already has something to paint (progressive reveal) */
        .tn-img-wrap.tn-loading.tn-partial img {
            visibility: visible;
        }
        
        /* Magnifying glass icon styles */
        .tn-magnify-icon {
            position: absolute;
            bottom: 4px;
            right: 4px;
            width: 25px;
            height: 25px;
            background: rgba(0, 0, 0, 0.6);
            border-radius: 3px;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            z-index: 10;
            user-select: none;
            transition: background 0.15s ease;
            font-size: 14px;
            line-height: 1;
        }
        
        .tn-magnify-icon:hover {
            background: rgba(0, 0, 0, 0.85);
        }
        
        .tn-magnify-icon::before {
            content: '🔍';
        }
        
        /* Full-size image viewer (lightbox) */
        #tn-lightbox {
            position: fixed;
            top: 0;
            left: 0;
            right: 0;
            bottom: 0;
            background: rgba(0, 0, 0, 0.85);
            display: flex;
            align-items: center;
            justify-content: center;
            z-index: 99999;
            opacity: 0;
            visibility: hidden;
            transition: opacity 0.2s ease, visibility 0.2s ease;
            cursor: zoom-out;
        }
        
        #tn-lightbox.visible {
            opacity: 1;
            visibility: visible;
        }
        
        #tn-lightbox img {
            max-height: 75vh;
            max-width: 75vw;
            border: 2px solid #000;
            object-fit: contain;
        }
        /* DEBUG: Bright red border on ALL images to help identify mystery element */
        img:not([src]), img[src=""] {
            outline: 5px solid red !important;
            background: yellow !important;
        }

        /* Loading spinner overlay */
        .tn-spinner {
            position: absolute;
            top: 0;
            left: 0;
            right: 0;
            bottom: 0;
            display: flex;
            align-items: center;
            justify-content: center;
            background: #222 !important; /* Solid opaque background to hide anything beneath */
            z-index: 9999;
            pointer-events: none;
        }
        .tn-spinner::after {
            content: '';
            width: 28px;
            height: 28px;
            border: 3px solid rgba(255,255,255,0.35);
            border-top-color: #3b82f6;
            border-radius: 50%;
            animation: tn-spin 0.7s linear infinite;
            box-shadow: 0 0 12px rgba(0,0,0,0.3);
        }
        @keyframes tn-spin {
            to { transform: rotate(360deg); }
        }

        /* Partially decoded: let the pixels through, shrink the spinner to a corner badge */
        .tn-img-wrap.tn-partial .tn-spinner {
            background: transparent !important;
            align-items: flex-start;
            justify-content: flex-end;
            padding: 4px;
        }
        .tn-img-wrap.tn-partial .tn-spinner::after {
            width: 14px;
            height: 14px;
            border-width: 2px;
            box-shadow: 0 0 6px rgba(0,0,0,0.8);
        }

        /* Modal / Config UI styles - Aligned with LTH */
        #s-conf-background-ldt { position:fixed; top:0; bottom:0; left:0; right:0; z-index:1000; background-color:rgba(50,50,50,0.6); }
        #s-conf-wrapper-ldt { background:#eee; color:#444; position:relative; width:80%; min-width:500px; max-width:900px; min-height:200px; overflow:hidden; margin:50px auto; font-size:14px; padding:15px 20px; border-radius:12px; box-shadow:0 0 20px rgba(0,0,0,0.6); max-height:90vh; overflow-y:auto; overflow-x:hidden; z-index:9999; }
        #s-conf-wrapper-ldt h1 { margin:0 0 12px 0; color:#333; font-size:18px; }
        #s-conf-wrapper-ldt h2 { margin:10px 0 8px 0; background:none; text-align:left; color:#333; padding:0px 0px 0px 10px; font-size:14px; font-weight:bold; }
        .ldt-section { margin:5px 0; padding:5px; border-radius:6px; background:linear-gradient(180deg,#ffffff,#f2f4f6); border:1px solid rgba(0,0,0,0.06); }
        .ldt-section h2 { margin:0 0 8px 0; font-size:13px; color:#333; font-weight:bold; }
        .ldt-grid { display:grid; grid-template-columns:1fr 1fr; gap:6px 15px; align-items:start; }
        @media (max-width:780px) { .ldt-grid { grid-template-columns:1fr; } #s-conf-wrapper-ldt { min-width:320px; } }
        .ldt-row { display:flex; align-items:center; gap:6px; flex-wrap:wrap; line-height:1.4; padding: 0px 0px 0px 18px;}
        .ldt-label { display:flex; align-items:center; gap:6px; width:100%; position:relative; font-size:13px; }
        .ldt-label-text { white-space:nowrap; }
        .ldt-label input[type='checkbox'] { margin:0; transform:scale(1.1); flex-shrink:0; }
        .ldt-label .ldt-control { flex:1; display:flex; justify-content:space-between; align-items:center; position:relative; }
        label { cursor:pointer; }
        input[type='number'].ldt-number { width:90px; padding:4px 6px; border-radius:4px; border:1px solid #ccc; font-size:12px; }
        select.ldt-select { padding:4px 6px; border-radius:4px; border:1px solid #ccc; font-size:12px; background:#fff; }
        .s-conf-save-ldt, .s-conf-close-ldt {background: #cfcfcf; margin-top: 12px; height: 22px; color: #000; border: 1px solid #777; border-radius: 6px; padding: 0px 4px; font-size: 12px; cursor: pointer; text-align: center;box-sizing: border-box;}
        .s-conf-buttons-ldt { display:flex; justify-content:center; gap:12px; margin-top:12px; border-top:1px solid #999; }
        .s-conf-buttons-ldt input[type='button'] { border-radius:6px; border:1px solid #444; }
        .s-conf-buttons-ldt input[type='button']:hover { background:#f0f0f0; }
        .ldt-note { color:#666; font-size:12px; margin-top:6px; line-height:1.4; }
    `);

    this.$ = this.jQuery = jQuery.noConflict(true);

    function ProgressBar() {
        var self = this;

        this.handle = jQuery('<div>');
        this.bar = jQuery('<div>');
        this.visibility_change_duration = 1; // in seconds
        this.bar_value_change_duration = 0.15; // in seconds

        this.init = function () {
            self.handle.css({
                'background': 'none',
                'width': '100%',
                'height': '4px',
                'position': 'fixed',
                'bottom': '0', // top or bottom
                'left': '0',
                'opacity': '1.0'
            });
            self.bar.css({
                'background': '#2688FF',
                'width': '0%',
                'height': '100%'
            });
            self.bar.appendTo(self.handle);
            self.handle.appendTo('body');

            self.set_visibility_change_duration(self.visibility_change_duration);
            self.set_bar_value_change_duration(self.bar_value_change_duration);
        };

        this.set_visibility_change_duration = function (value) {
            self.visibility_change_duration = value;
            self.handle.css({
                'transition': 'visibility ' + value + 's ease-in ' + value + 's, opacity ' + value + 's ease-in',
                'transition-delay': '0s'
            });
        };

        this.set_bar_value_change_duration = function (value) {
            self.bar_value_change_duration = value;
            self.bar.css({ 'transition': 'width ' + value + 's linear' });
        };

        this.set_value = function (value) {
            self.bar.css({ 'width': value * 100 + '%' });
        };

        this.show = function () {
            self.handle.css({
                'visibility': 'visible',
                'opacity': '1.0'
            });
        };

        this.hide = function () {
            self.handle.css({
                'visibility': 'hidden',
                'opacity': '0.0'
            });
        };

        this.init();
    }

    function get_$category($row) {
        var $category;

        $category = jQuery('td.cats_col', $row);
        if ($category.length)
            return $category;

        $category = jQuery('td.cats_cols', $row);
        if ($category.length)
            return $category;

        $category = jQuery('td > div[title]', $row).parent();
        if ($category.length)
            return $category;

        return jQuery();
    }

    function get_$title($row) {
        var $title;

        $title = jQuery('td.cats_col + td', $row);
        if ($title.length)
            return $title;

        $title = jQuery('td.cats_cols + td', $row);
        if ($title.length)
            return $title;

        $title = jQuery('td > div[title]', $row).parent().next('td');
        if ($title.length)
            return $title;

        return jQuery();
    }

    function disable_images(html) {
        // replace src inside img node with data-src
        // to prevent preloading all images by browser
        return html.replace(/ src=/g, ' data-src=');
    }

    // --- Image Cache Manager for IndexedDB ---
    function ImageCacheManager(enableCaching, maxCachedImages) {
        var self = this;
        this.enabled = !!enableCaching;
        this.maxImages = Math.max(1, Math.floor(maxCachedImages || 100));
        this.dbName = 'LDT_ImageCache';
        this.storeName = 'images';
        this.db = null;
        this.initPromise = null;
        this.writesSinceTrim = 0;
        this.trimInterval = 25; // only run eviction every N writes

        // Initialize IndexedDB
        this.init = function() {
            if (!self.enabled) return Promise.resolve();
            if (self.initPromise) return self.initPromise;

            self.initPromise = new Promise((resolve) => {
                try {
                    const request = indexedDB.open(self.dbName, 1);
                    request.onerror = () => {
                        if (window.ldtDebugLog) window.ldtDebugLog('error', 'IndexedDB open failed: ' + request.error);
                        self.enabled = false;
                        resolve();
                    };
                    request.onblocked = () => { self.enabled = false; resolve(); };
                    request.onsuccess = () => {
                        self.db = request.result;
                        if (window.ldtDebugLog) window.ldtDebugLog('caching', 'IndexedDB initialized');
                        resolve();
                    };
                    request.onupgradeneeded = (e) => {
                        const db = e.target.result;
                        if (!db.objectStoreNames.contains(self.storeName)) {
                            const store = db.createObjectStore(self.storeName, { keyPath: 'url' });
                            store.createIndex('timestamp', 'timestamp', { unique: false });
                        }
                    };
                } catch (e) {
                    if (window.ldtDebugLog) window.ldtDebugLog('error', 'IndexedDB init error: ' + e.message);
                    self.enabled = false;
                    resolve();
                }
            });
            return self.initPromise;
        };

        // Get image from cache. Returns { url, blob | dataUrl, timestamp } or null.
        // NOTE: this used to bail out immediately when `db` wasn't open yet, which meant the
        // entire first screen of images missed the cache on every single page load.
        this.getImage = function(url) {
            if (!self.enabled) return Promise.resolve(null);
            return self.init().then(() => {
                if (!self.db) return null;
                return new Promise((resolve) => {
                    try {
                        const tx = self.db.transaction([self.storeName], 'readonly');
                        const store = tx.objectStore(self.storeName);
                        const request = store.get(url);
                        request.onsuccess = () => {
                            if (request.result && window.ldtDebugLog) {
                                window.ldtDebugLog('caching', 'Cache hit for ' + url);
                            }
                            resolve(request.result || null);
                        };
                        request.onerror = () => resolve(null);
                    } catch (e) {
                        if (window.ldtDebugLog) window.ldtDebugLog('error', 'Cache get error: ' + e.message);
                        resolve(null);
                    }
                });
            }).catch(() => null);
        };

        // Store image in cache. `payload` may be a Blob (preferred) or a data-URL string.
        this.setImage = function(url, payload) {
            if (!self.enabled) return Promise.resolve();
            return self.init().then(() => {
                if (!self.db) return;
                return new Promise((resolve) => {
                    try {
                        const tx = self.db.transaction([self.storeName], 'readwrite');
                        const store = tx.objectStore(self.storeName);
                        const isBlob = (typeof Blob !== 'undefined') && (payload instanceof Blob);
                        const data = {
                            url: url,
                            blob: isBlob ? payload : null,
                            dataUrl: isBlob ? null : payload,
                            type: isBlob ? (payload.type || '') : '',
                            timestamp: Date.now()
                        };
                        const request = store.put(data);
                        request.onsuccess = () => {
                            if (window.ldtDebugLog) window.ldtDebugLog('caching', 'Cached image ' + url);
                            // Eviction used to run a count() + cursor scan on EVERY insert.
                            self.writesSinceTrim++;
                            if (self.writesSinceTrim >= self.trimInterval) {
                                self.writesSinceTrim = 0;
                                self.enforceMaxSize();
                            }
                            resolve();
                        };
                        request.onerror = () => {
                            if (window.ldtDebugLog) window.ldtDebugLog('error', 'Cache set error: ' + request.error);
                            resolve();
                        };
                    } catch (e) {
                        if (window.ldtDebugLog) window.ldtDebugLog('error', 'Cache set error: ' + e.message);
                        resolve();
                    }
                });
            }).catch(() => {});
        };

        // Enforce max cache size by deleting oldest entries
        this.enforceMaxSize = function() {
            if (!self.enabled || !self.db) return;
            try {
                const tx = self.db.transaction([self.storeName], 'readwrite');
                const store = tx.objectStore(self.storeName);
                const countRequest = store.count();
                countRequest.onsuccess = () => {
                    const count = countRequest.result;
                    if (count > self.maxImages) {
                        const index = store.index('timestamp');
                        const range = IDBKeyRange.upperBound(Date.now());
                        const delRequest = index.openCursor(range);
                        let deleted = 0;
                        delRequest.onsuccess = (event) => {
                            const cursor = event.target.result;
                            if (cursor && deleted < (count - self.maxImages)) {
                                cursor.delete();
                                deleted++;
                                cursor.continue();
                            }
                        };
                    }
                };
            } catch (e) {
                if (window.ldtDebugLog) window.ldtDebugLog('error', 'Cache cleanup error: ' + e.message);
            }
        };

        // Clear entire cache
        this.clear = function() {
            if (!self.db) return Promise.resolve();
            return new Promise((resolve) => {
                try {
                    const tx = self.db.transaction([self.storeName], 'readwrite');
                    const store = tx.objectStore(self.storeName);
                    store.clear().onsuccess = () => resolve();
                } catch (e) {
                    if (window.ldtDebugLog) window.ldtDebugLog('error', 'Cache clear error: ' + e.message);
                    resolve();
                }
            });
        };

        // Initialize on creation
        this.init();
    }

    function ImagesFromHover(replace_categories) {
        this.get_image_src = function ($row) {
            var script = jQuery('script', $row).text().trim();
            var matches = script.match(/^var.*?= ?(.*)$/);
            if (matches && matches.length == 2) {
                var hover_html = eval(matches[1]);
                if (hover_html === undefined) {
                    return;
                }
                var safe_html = disable_images(hover_html);
                var $frag = jQuery(safe_html);
                var $img = $frag.find('img').first();
                var src = $img.data('src');
                if (!src) {
                    // Use a site-relative 'no image' placeholder. Preserve host (including www) and port.
                    var host = window.location.host;
                    return window.location.protocol + '//' + host + '/static/common/noartwork/noimage.png';
                }
                return src;
            }
        };

        this.attach_image = function ($row, $img) {
            var $wrap = $img.data('$wrap') || $img;
            if (replace_categories) {
                var $category = get_$category($row);
                $category.append($wrap);
            }
            else {
                var $title = get_$title($row);
                $wrap.css({
                    'float': 'left',
                    'margin-right': '7px'
                });
                $title.prepend($wrap);
            }
        };
    }

    function parseReferrerHosts(value) {
        return value.split(';').map(host => host.trim().toLowerCase()).filter(Boolean);
    }

    function validReferrerHost(host) {
        return host.length <= 253 && host.split('.').every(label =>
            label.length > 0 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label));
    }

    function LazyThumbnails(progress, backend, image_size, preserve_animated_images, replace_categories, remove_categories, custom_category_overlay,
                            max_image_size, max_retry_attempts, retry_delay_ms, blacklisted_domains, blocked_placeholder_scale,
                            sequential_load, sequential_load_delay_ms, concurrent_active_loads, host_rewrites, auto_refresh_failed_after_ms, stall_timeout_ms,
                            blob_fetch_hosts, blob_fetch_on_error, blob_fetch_on_stall, enable_image_caching, max_cached_images,
                            cache_via_blob, per_host_concurrent_loads, retry_backoff_multiplier, retry_backoff_max_ms, referrer_hosts) {
        var self = this;
        // --- Helper: schedule a single timer for retry or stall per image ---
        const scheduleImageTimer = ($img, ms, cb) => {
            const prev = $img.data('imgTimerId');
            if (prev) { clearTimeout(prev); $img.removeData('imgTimerId'); }
            if (ms > 0 && typeof cb === 'function') {
                $img.data('imgTimerId', setTimeout(cb, ms));
            }
        };

        this.image_size = (typeof image_size === 'string') ? image_size : 'Thumbnail';
        this.preserve_animated_images = !!preserve_animated_images;

        this.$torrent_table = null;
        this.images = [];
        this._seqTimerId = null;
        this._seqBusy = false;
        this._activeLoads = 0;
        this._pumping = false;
        this._pumpAgain = false;
        this._pending = null;
        this._watchdogId = null;
        this._lastProgressAt = Date.now();
        this.attach_image = backend.attach_image;
        this.get_image_src = backend.get_image_src;
        this.image_index = 0;
        this.preload_ratio = 0.6;
        this.max_retry_attempts = Number.isFinite(max_retry_attempts) ? max_retry_attempts : 0;
        this.retry_delay_ms = Number.isFinite(retry_delay_ms) ? retry_delay_ms : 0;
        this.blacklisted_domains = blacklisted_domains || [];
        this.host_rewrites = host_rewrites || [];
        this.referrer_hosts = referrer_hosts || [];

        // Initialize image cache manager
        this.cache = new ImageCacheManager(enable_image_caching, max_cached_images);
        this.friendly_hosts = [
            {
                pattern: /https?:\/\/(jerking|fapping|cache)\.empornium\.(ph|sx).*/,
                replace_to_small: [/(?:\.(?:th|md))?\.([^.]+)$/, '.th.$1'],
                replace_to_full: [/(?:\.(?:th|md))?\.([^.]+)$/, '.$1']
            },
            {
                pattern: /https?:\/\/hamsterimg\.net.*/,
                replace_to_small: [/(?:\.(?:th|md))?\.([^.]+)$/, '.th.$1'],
                replace_to_full: [/(?:\.(?:th|md))?\.([^.]+)$/, '.$1']
            }
        ];



        this.to_original_url = function (src) {
            if (!src) return src;
            const rule = self.friendly_hosts.find(h => h.pattern.test(src));
            return rule ? String.prototype.replace.apply(src, rule.replace_to_full) : src;
        };

        this._isAnimatedExt = (url) => url && /\.(gif|webp)(?:$|[?#])/i.test(url);



        // Helper: safely apply replace pattern to URL pathname only
        const applyReplaceToPath = (urlStr, replacePattern) => {
            try {
                const u = new URL(urlStr, window.location.href);
                const origPath = u.pathname || '/';
                const newPath = String.prototype.replace.apply(origPath, replacePattern);
                if (newPath !== origPath) { u.pathname = newPath; return u.toString(); }
                return urlStr;
            } catch (e) {
                return String.prototype.replace.apply(urlStr, replacePattern);
            }
        };

        this.rewrite_by_image_size = function (src, imageSize) {
            if (!src) return src;
            if (self.preserve_animated_images && self._isAnimatedExt(src)) return src;
            const rule = self.friendly_hosts.find(h => h.pattern.test(src));
            if (!rule) return src;
            const size = String(imageSize || '').toLowerCase();
            if (size === 'thumbnail') return applyReplaceToPath(src, rule.replace_to_small);
            if (size === 'medium') {
                rule.replace_to_medium = rule.replace_to_medium || [/(?:\.(?:th|md))?\.([^.]+)$/, '.md.$1'];
                return applyReplaceToPath(src, rule.replace_to_medium);
            }
            if (size === 'full') return applyReplaceToPath(src, rule.replace_to_full);
            return src;
        };



        this.sequential_load = !!sequential_load;
        this.sequential_load_delay_ms = Number.isFinite(sequential_load_delay_ms) ? sequential_load_delay_ms : 0;
        this.concurrent_limit = Math.max(1, Math.floor(concurrent_active_loads) || 1);
        this.auto_refresh_failed_after_ms = (auto_refresh_failed_after_ms >= 0) ? auto_refresh_failed_after_ms : 0;
        this.stall_timeout_ms = (stall_timeout_ms > 0) ? stall_timeout_ms : 6000;
        this.blob_fetch_hosts = blob_fetch_hosts || [];
        this.blob_fetch_on_error = !!blob_fetch_on_error;
        this.blob_fetch_on_stall = !!blob_fetch_on_stall;
        this.cache_via_blob = !!cache_via_blob;
        this.per_host_limit = Math.max(1, Math.floor(per_host_concurrent_loads) || 1);
        this.retry_backoff_multiplier = Number.isFinite(retry_backoff_multiplier) && retry_backoff_multiplier >= 1 ? retry_backoff_multiplier : 1;
        this.retry_backoff_max_ms = Number.isFinite(retry_backoff_max_ms) && retry_backoff_max_ms > 0 ? retry_backoff_max_ms : 10000;
        this._hostLoads = Object.create(null);
        this._objectUrls = [];

        // Hostname key used for per-host concurrency accounting.
        this._hostKey = function (url) {
            const parsed = self._parseURLHost(url);
            return parsed ? parsed.host : '';
        };

        // Object URLs must be revoked or they leak the whole decoded image for the page's life.
        this._trackObjectUrl = function (u) {
            self._objectUrls.push(u);
            if (self._objectUrls.length > 400) {
                try { URL.revokeObjectURL(self._objectUrls.shift()); } catch (e) {}
            }
            return u;
        };

        // Exponential backoff so we stop hammering a host that is already throttling us.
        this._backoffDelay = function (attempt) {
            const base = self.retry_delay_ms > 0 ? self.retry_delay_ms : 0;
            if (!base) return 0;
            const d = base * Math.pow(self.retry_backoff_multiplier, Math.max(0, attempt));
            // Jitter avoids every stalled thumbnail retrying on the same tick.
            return Math.min(self.retry_backoff_max_ms, Math.round(d * (0.85 + Math.random() * 0.3)));
        };


        this._parseURLHost = (url) => {
            if (!url) return null;
            try {
                const u = new URL(url, window.location.href);
                return { url: u, host: (u.hostname || '').toLowerCase() };
            } catch (e) { return null; }
        };

        this._hostMatches = (host, domainList) => {
            if (!host || !domainList) return false;
            return domainList.some(d => {
                const dom = (d || '').toLowerCase().trim();
                return dom && (host === dom || host.endsWith('.' + dom));
            });
        };

        this._sendsReferrer = (url) => {
            const parsed = self._parseURLHost(url);
            return !!parsed && self._hostMatches(parsed.host, self.referrer_hosts);
        };

        this._referrerHeaders = (url) => {
            const parsed = self._parseURLHost(url);
            if (!parsed || !self._sendsReferrer(url) ||
                (window.location.protocol === 'https:' && parsed.url.protocol !== 'https:')) return {};
            return { Referer: window.location.origin + '/' };
        };

        this.rewrite_host = function (url) {
            const parsed = self._parseURLHost(url);
            if (!parsed || !self.host_rewrites.length) return url;
            const { url: u, host } = parsed;
            for (const rule of self.host_rewrites) {
                const from = (rule.from || '').toLowerCase().trim();
                const to = (rule.to || '').trim();
                if (!from || !to) continue;
                const matches = rule.subdomains ? (host === from || host.endsWith('.' + from)) : (host === from);
                if (matches) {
                    u.hostname = to;
                    if (rule.force_https) u.protocol = 'https:';
                    return u.toString();
                }
            }
            return url;
        };


        this._isBlobFetchHost = (url) => {
            const parsed = self._parseURLHost(url);
            return parsed ? self._hostMatches(parsed.host, self.blob_fetch_hosts) : false;
        };

        // Fetch the image as a Blob via Tampermonkey, set it on <img> as a blob: URL



        this._fetchImageAsBlob = function (url, $img) {
            if (!url || !$img || !$img[0] || $img.data('blobFetchInFlight')) return;
            $img.data('blobFetchInFlight', true);

            // Always route completion through the session's one-shot signal so the
            // sequential scheduler can never lose a worker slot.
            const done = () => {
                const fn = $img.data('emitDone');
                if (typeof fn === 'function') fn(); else $img.trigger('tnDone');
            };

            const markFailed = () => {
                self.clearImageState($img);
                $img.addClass('tn-failed').data('isLoading', false).removeData('blobFetchInFlight');
                done();
            };

            GM_xmlhttpRequest({
                method: 'GET',
                url: url,
                headers: self._referrerHeaders(url),
                responseType: 'blob',
                timeout: 15000,
                onload: function (resp) {
                    if ($img.data('doneFired')) { $img.removeData('blobFetchInFlight'); return; }
                    if (resp.status >= 200 && resp.status < 300 && resp.response) {
                        try {
                            const reader = new FileReader();
                            reader.onerror = markFailed;
                            reader.onloadend = function () {
                                if (!reader.result) { markFailed(); return; }
                                self.clearImageState($img);
                                $img.removeClass('tn-stalled tn-failed')
                                    .data('fromCache', false)
                                    .data('isLoading', true)
                                    .removeData('blobFetchInFlight')
                                    .prop('src', reader.result);
                                // Safety net in case the data URL never fires load/error.
                                scheduleImageTimer($img, self.stall_timeout_ms, function () {
                                    const el = $img[0];
                                    if (el && el.complete && el.naturalWidth > 0) return;
                                    $img.addClass('tn-failed').data('isLoading', false);
                                    done();
                                });
                            };
                            reader.readAsDataURL(resp.response);
                        } catch (e) { markFailed(); }
                    } else { markFailed(); }
                },
                onerror: markFailed,
                ontimeout: markFailed
            });
        };



        this.isBlacklisted = (url) => {
            const parsed = self._parseURLHost(url);
            return parsed ? self._hostMatches(parsed.host, self.blacklisted_domains) : false;
        };

        this.block_placeholder_data_uri = (size) => {
            const h = Math.max(1, Math.round((size || max_image_size) * blocked_placeholder_scale));
            return `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='${h}' height='${h}' viewBox='0 0 32 32'><rect fill='#eee' width='32' height='32'/><circle cx='16' cy='16' r='11' fill='#e33'/><path d='M10 10L22 22M22 10L10 22' stroke='#fff' stroke-width='4' stroke-linecap='round'/></svg>`)}`;
        };



        this.create_img = function (src, small) {
            var $wrap = jQuery('<span class="tn-img-wrap"></span>');
            var $img = jQuery('<img>');
            var min_size = small ? '50px' : max_image_size + 'px';
            $img.attr('decoding', 'async');
            $img.attr('referrerpolicy', self._sendsReferrer(src) ? 'strict-origin' : 'no-referrer');
            $img.data('src', src);
            $img.data('retryCount', 0);
            $img.css({
                'max-width': max_image_size + 'px',
                'max-height': max_image_size + 'px',
            });
            // Set wrapper size explicitly so spinner is properly sized before image loads
            $wrap.css({
                'min-width': min_size,
                'min-height': min_size
            });
            $wrap.append($img);
            // Store reference to wrapper on the image
            $img.data('$wrap', $wrap);
            return $img;
        };


        // --- Progressive reveal -------------------------------------------------------
        // Big GIF/WebP files decode incrementally: the browser can paint the first frame
        // (and keep painting more) long before `load` fires. Poll for naturalWidth > 0 and
        // drop the opaque spinner overlay as soon as there is anything to show, so slow
        // animated images appear immediately instead of sitting behind a spinner.
        this.stopProgressiveReveal = function ($img) {
            const id = $img.data('revealPollId');
            if (id) {
                clearInterval(id);
                $img.removeData('revealPollId');
            }
        };

        this.startProgressiveReveal = function ($img) {
            self.stopProgressiveReveal($img);
            const imgEl = $img[0];
            const $wrap = $img.data('$wrap');
            if (!imgEl || !$wrap) return;

            const reveal = () => {
                // naturalWidth becomes non-zero once enough bytes arrived to size/decode
                // the first frame — that is exactly "we have something to show".
                if (imgEl.naturalWidth > 0) {
                    $wrap.addClass('tn-partial');
                    // Let the wrapper collapse to the real image box instead of the
                    // placeholder min-size, so the reveal isn't letterboxed.
                    $wrap.css({ 'min-width': '', 'min-height': '' });
                    self.stopProgressiveReveal($img);
                    return true;
                }
                return false;
            };

            if (reveal()) return;
            $img.data('revealPollId', setInterval(() => {
                if ($img.data('doneFired') || !imgEl.isConnected) { self.stopProgressiveReveal($img); return; }
                reveal();
            }, 120));
        };

        // Centralized function to completely reset image visual state
        this.clearImageState = function($img) {
            const imgEl = $img[0];

            // Cancel ALL pending timers for this image (legacy keys kept for safety)
            const timers = ['imgTimerId', 'retryTimeoutId', 'attemptTimerId'];
            timers.forEach(timerKey => {
                const tid = $img.data(timerKey);
                if (tid) {
                    clearTimeout(tid);
                    $img.removeData(timerKey);
                }
            });

            // Stop any progressive-reveal poller
            self.stopProgressiveReveal($img);

            // Remove spinner and loading class from wrapper
            const $wrap = $img.data('$wrap');
            if ($wrap) {
                $wrap.removeClass('tn-loading tn-partial');
                $wrap.find('.tn-spinner').remove();
                $wrap.css({ 'min-width': '', 'min-height': '' });
            }

            // Force remove classes using DOM directly
            if (imgEl) {
                imgEl.classList.remove('tn-failed', 'tn-stalled', 'tn-blocked');
                imgEl.style.opacity = '';
                imgEl.style.minWidth = '';
                imgEl.style.minHeight = '';
            }

            // Clear loading flags
            $img.data('isLoading', false);
        };

        this.show_img = function ($img) {
            const originalSrc = $img.data('src');
            const $row = $img.data('row');
            const imgEl = $img[0];

            // --- One-shot completion signal for THIS show_img session --------------------
            // Every exit path must call emitDone() exactly once, otherwise the sequential
            // scheduler leaks a worker slot and eventually deadlocks (images never load).
            $img.data('doneFired', false);
            const emitDone = function () {
                if ($img.data('doneFired')) return;
                $img.data('doneFired', true);
                $img.trigger('tnDone');
            };
            $img.data('emitDone', emitDone);

            // Skip hidden torrent rows
            const rowEl = $row && $row[0];
            if (rowEl && (rowEl.offsetParent === null || (rowEl.offsetWidth === 0 && rowEl.offsetHeight === 0))) {
                $img.off('error.lazyRetry load.lazyRetry').data('loaded', false);
                self.clearImageState($img);
                window.logSkip('Torrent Row Hidden - Skipping Image');
                emitDone();
                return;
            }

            // Short-circuit for blacklisted hosts
            if (self.isBlacklisted(originalSrc)) {
                $img.off('error.lazyRetry load.lazyRetry');
                self.clearImageState($img);
                $img.prop('src', self.block_placeholder_data_uri(max_image_size))
                    .data('blocked', true).addClass('tn-blocked')
                    .css({ 'min-width': '', 'min-height': '' });
                window.logSkip('Blacklisted host - Skipping Image');
                emitDone();
                return;
            }

            // Already good, or already in flight from an earlier session: release the slot
            // immediately instead of silently swallowing the completion signal.
            if ($img.data('loaded') || $img.data('isLoading')) {
                window.logSkip('Image already loaded / in-flight - Skipping');
                emitDone();
                return;
            }

            // Start clean visual surface
            if (imgEl) {
                imgEl.style.minWidth = '';
                imgEl.style.minHeight = '';
            }

            window.logBegin(originalSrc);
            $img.data('isLoading', true);
            // Add spinner overlay to wrapper when loading starts
            var $wrap = $img.data('$wrap');
            if ($wrap && !$wrap.find('.tn-spinner').length) {
                $wrap.addClass('tn-loading');
                $wrap.append('<div class="tn-spinner"></div>');
            }

            // --- Helper: per-attempt stall watchdog (single shared timer slot) -----------
            function startStallTimer() {
                scheduleImageTimer($img, self.stall_timeout_ms, function () {
                    if ($img.data('doneFired') || $img.data('loaded')) return;
                    const el = $img[0];
                    if (el && el.complete && el.naturalWidth > 0) { onLoad(); return; }
                    $img.addClass('tn-stalled');
                    window.logTimeout($img.data('src'));
                    if (self.blob_fetch_on_stall && self._isBlobFetchHost(originalSrc)) {
                        self._fetchImageAsBlob(originalSrc, $img);
                        return;
                    }
                    // Treat a stall as a transient failure and use the normal retry budget.
                    scheduleRetry($img.data('retryCount') || 0, originalSrc);
                });
            }

            // --- Helper: (re)arm handlers for EVERY attempt, then kick off the request ---
            // Handlers are .one() so they must be re-attached before each new src, otherwise
            // a successful retry never reports completion.
            function armAndLoad(src) {
                if ($img.data('doneFired')) return;
                $img.off('load.lazyRetry error.lazyRetry')
                    .one('load.lazyRetry', onLoad)
                    .one('error.lazyRetry', onError)
                    .data('isLoading', true)
                    .attr('referrerpolicy', self._sendsReferrer(src) ? 'strict-origin' : 'no-referrer')
                    .prop('src', src);
                startStallTimer();
                // Show partially decoded pixels as soon as the decoder has any.
                self.startProgressiveReveal($img);
            }

            // --- Attempt a URL, preferring the cacheable Blob path -----------------------
            // Canvas readback is tainted for cross-origin images, so a plain <img> load can
            // never populate the cache. Fetching the bytes ourselves gives us both the
            // rendered image AND a storable Blob from a single request.
            function startAttempt(src) {
                if ($img.data('doneFired')) return;
                const cacheable = self.cache && self.cache.enabled && self.cache_via_blob &&
                                  /^https?:/i.test(src || '');
                if (!cacheable) { armAndLoad(src); return; }

                $img.data('isLoading', true);
                startStallTimer();
                GM_xmlhttpRequest({
                    method: 'GET',
                    url: src,
                    headers: self._referrerHeaders(src),
                    responseType: 'blob',
                    timeout: Math.max(8000, self.stall_timeout_ms * 2),
                    onload: function (resp) {
                        if ($img.data('doneFired')) return;
                        const blob = resp && resp.response;
                        const okStatus = resp && resp.status >= 200 && resp.status < 300;
                        const isImage = blob && blob.size > 0 && (!blob.type || blob.type.indexOf('image/') === 0);
                        if (!okStatus || !isImage) {
                            // Not an image (403 / HTML interstitial / empty) — fall back to the
                            // plain <img> path so the existing error+probe logic can handle it.
                            armAndLoad(src);
                            return;
                        }
                        try {
                            self.cache.setImage(originalSrc, blob);
                            $img.data('fromCache', true); // already stored; don't re-cache on load
                            armAndLoad(self._trackObjectUrl(URL.createObjectURL(blob)));
                        } catch (e) {
                            armAndLoad(src);
                        }
                    },
                    onerror: () => { if (!$img.data('doneFired')) armAndLoad(src); },
                    ontimeout: () => { if (!$img.data('doneFired')) armAndLoad(src); }
                });
            }

            function giveUp() {
                $img.removeClass('tn-stalled').addClass('tn-failed')
                    .off('load.lazyRetry error.lazyRetry');
                self.clearImageState($img);
                emitDone();
            }

            // --- Cache the successfully decoded bitmap (best effort) ---------------------
            function cacheResult() {
                if (!(self.cache && self.cache.enabled)) return;
                if ($img.data('fromCache')) return; // came from / already written to cache
                if (!imgEl || !imgEl.complete || !imgEl.naturalWidth) return;
                try {
                    const currentSrc = imgEl.src || '';
                    if (currentSrc.startsWith('data:')) {
                        // Already a data URL (blob-fetch result) — store directly
                        self.cache.setImage(originalSrc, currentSrc);
                        return;
                    }
                    // Canvas readback taints (and throws) for cross-origin images, which is
                    // the common case here — skip the pointless work entirely.
                    let sameOrigin = false;
                    try { sameOrigin = new URL(currentSrc, location.href).origin === location.origin; } catch (e) {}
                    if (!sameOrigin) return;
                    const canvas = document.createElement('canvas');
                    canvas.width = imgEl.naturalWidth;
                    canvas.height = imgEl.naturalHeight;
                    canvas.getContext('2d').drawImage(imgEl, 0, 0);
                    canvas.toBlob(b => { if (b) self.cache.setImage(originalSrc, b); });
                } catch (e) { /* ignore cache failures */ }
            }

            // --- Success handler ---------------------------------------------------------
            function onLoad() {
                if ($img.data('doneFired')) return;
                // Some browsers fire load for a broken/0-byte response; verify.
                if (!imgEl || !imgEl.complete || imgEl.naturalWidth === 0) { onError(); return; }
                self.clearImageState($img);
                $img.removeClass('tn-failed tn-stalled')
                    .data('retryCount', 0)
                    .data('loaded', true);
                window.logFinish(originalSrc);
                cacheResult();
                emitDone();
            }

            // --- Helper: Schedule a retry with exponential backoff -----------------------
            function scheduleRetry(count, delaySrc) {
                if ($img.data('doneFired')) return;
                if (count >= self.max_retry_attempts) { giveUp(); return; }
                const nextCount = count + 1;
                $img.data('retryCount', nextCount);
                const delayMs = self._backoffDelay(count);
                const doRetry = () => {
                    if ($img.data('doneFired') || $img.data('loaded')) return;
                    const el = $img[0];
                    if (el && el.complete && el.naturalWidth > 0) { onLoad(); return; }
                    window.logRetry(nextCount, delaySrc);
                    armAndLoad(delaySrc);
                };
                if (delayMs > 0) {
                    window.logWait(delayMs);
                    $img.data('isLoading', true);
                    scheduleImageTimer($img, delayMs, doRetry);
                } else {
                    doRetry();
                }
            }

            // --- Helper: cheap probe. HEAD first; only pull the body when we actually ----
            // need to scrape an HTML interstitial for a real <img> URL.
            function probeUrl(cb) {
                const contentTypeOf = (resp) => {
                    const headers = (resp && resp.responseHeaders) ? String(resp.responseHeaders) : '';
                    const m = headers.match(/content-type:\s*([^\r\n;]+)/i);
                    return m ? (m[1] || '').trim().toLowerCase() : '';
                };
                const doGet = () => {
                    GM_xmlhttpRequest({
                        method: 'GET',
                        url: originalSrc,
                        headers: self._referrerHeaders(originalSrc),
                        timeout: 10000,
                        onload: (r) => cb(r && r.status, contentTypeOf(r), (typeof r.responseText === 'string') ? r.responseText : ''),
                        onerror: () => cb(0, '', ''),
                        ontimeout: () => cb(0, '', '')
                    });
                };
                GM_xmlhttpRequest({
                    method: 'HEAD',
                    url: originalSrc,
                    headers: self._referrerHeaders(originalSrc),
                    timeout: 6000,
                    onload: function (r) {
                        const status = r && r.status;
                        const ct = contentTypeOf(r);
                        if (status === 404) { cb(404, ct, ''); return; }
                        if (ct && ct.indexOf('image/') === 0) { cb(status, ct, ''); return; }
                        doGet(); // non-image (or unknown) — fetch the body so we can scrape it
                    },
                    onerror: doGet,   // some hosts reject HEAD
                    ontimeout: doGet
                });
            }

            // --- Failure handler ---------------------------------------------------------
            function onError() {
                if ($img.data('doneFired')) return;
                if (imgEl && imgEl.complete && imgEl.naturalWidth > 0) { onLoad(); return; }

                // Cancel the stall watchdog while the probe is running.
                scheduleImageTimer($img, 0, null);

                const currentCount = $img.data('retryCount') || 0;
                const scheduleNormalRetry = () => scheduleRetry(currentCount, originalSrc);

                // Blob fallback for hosts that misbehave with plain <img> requests.
                if (self.blob_fetch_on_error && self._isBlobFetchHost(originalSrc) && !$img.data('blobTried')) {
                    $img.data('blobTried', true);
                    self._fetchImageAsBlob(originalSrc, $img);
                    return;
                }

                probeUrl(function (status, contentType, bodyText) {
                    if ($img.data('doneFired')) return;
                    try {
                        const looksLikeHtml = /<\s*html/i.test(bodyText || '');

                        // 404: prefer the original/full-size URL once before normal retries.
                        if (status === 404) {
                            if (!$img.data('first404Done')) {
                                $img.data('first404Done', true);
                                const originalFull = self.to_original_url(originalSrc);
                                window.logRetry(currentCount + 1, originalFull);
                                $img.data('retryCount', currentCount + 1);
                                armAndLoad(originalFull);
                                return;
                            }
                            scheduleNormalRetry();
                            return;
                        }

                        // Non-image content-type or HTML body: try to extract an in-page <img>
                        if ((contentType && contentType.indexOf('image/') !== 0) || looksLikeHtml) {
                            let token = '';
                            try {
                                const u = new URL(originalSrc, window.location.href);
                                const segs = (u.pathname || '').split('/').filter(Boolean);
                                token = segs.length ? segs[segs.length - 1] : '';
                            } catch (e) {
                                token = (originalSrc || '').split('/').pop() || '';
                            }
                            token = token.replace(/\.[^/.?#]+$/, '');

                            let foundImg = null;
                            if (bodyText) {
                                const imgRegex = /<img[^>]+src=["']([^"']+)["']/gi;
                                let m; const candidates = [];
                                while ((m = imgRegex.exec(bodyText)) !== null) {
                                    let srcVal = m[1];
                                    try { srcVal = new URL(srcVal, originalSrc).toString(); } catch (e) { /* keep raw */ }
                                    candidates.push(srcVal);
                                }
                                if (token) {
                                    for (const c of candidates) {
                                        if (c.indexOf(token) !== -1) { foundImg = c; break; }
                                    }
                                }
                                if (!foundImg && candidates.length) foundImg = candidates[0];
                            }

                            if (foundImg && !$img.data('scrapedOnce')) {
                                $img.data('scrapedOnce', true);
                                window.logRetry(currentCount + 1, foundImg);
                                if (window.ldtDebugLog) window.ldtDebugLog('network', 'Probe returned HTML; retrying with discovered image: ' + foundImg);
                                $img.data('retryCount', currentCount + 1);
                                armAndLoad(foundImg);
                                return;
                            }

                            if (window.ldtDebugLog) window.ldtDebugLog('network', 'Probe returned non-image content. Scheduling retry: ' + originalSrc);
                            scheduleNormalRetry();
                            return;
                        }
                    } catch (e) {
                        if (window.ldtDebugLog) window.ldtDebugLog('error', 'LDT probe parse error: ' + e.message);
                    }

                    // Transient / unknown failure: normal bounded retry.
                    scheduleNormalRetry();
                });
            }

            // --- First attempt: check the cache, then arm handlers and load --------------
            // Only consult the cache when something can actually populate it. With
            // cache_via_blob off, cross-origin images are never cached, so an IndexedDB
            // round-trip before every image would be pure added latency.
            const useCache = self.cache && self.cache.enabled && self.cache_via_blob;
            if (useCache) {
                let settled = false;
                const startFresh = () => {
                    if (settled) return;
                    settled = true;
                    $img.data('fromCache', false);
                    startAttempt(originalSrc);
                };
                const startCached = (src) => {
                    if (settled) return;
                    settled = true;
                    $img.data('fromCache', true);
                    armAndLoad(src);
                };
                // Never let a hung IndexedDB read strand the image.
                const cacheGuard = setTimeout(startFresh, 1500);
                self.cache.getImage(originalSrc).then(entry => {
                    clearTimeout(cacheGuard);
                    if (entry && entry.blob && entry.blob.size) {
                        if (window.ldtDebugLog) window.ldtDebugLog('caching', 'Loading from cache (blob) - ' + originalSrc);
                        startCached(self._trackObjectUrl(URL.createObjectURL(entry.blob)));
                    } else if (entry && entry.dataUrl) {
                        if (window.ldtDebugLog) window.ldtDebugLog('caching', 'Loading from cache - ' + originalSrc);
                        startCached(entry.dataUrl);
                    } else {
                        startFresh();
                    }
                }).catch(() => {
                    clearTimeout(cacheGuard);
                    startFresh();
                });
            } else {
                $img.data('fromCache', false);
                armAndLoad(originalSrc);
            }
        };











        this.fix_title = function ($row) {
            var $title = get_$title($row);
            $title.css({
                'vertical-align': 'top'
            });
        };

        this.thumbnalize = function (src, to_full) {
            for (var i = 0; i < self.friendly_hosts.length; i++) {
                var item = self.friendly_hosts[i];
                if (item.pattern.test(src)) {
                    var replace_pattern = to_full ? item.replace_to_full : item.replace_to_small;
                    return String.prototype.replace.apply(src, replace_pattern);
                }
            }
        }


        this.attach_thumbnails = function () {
            self.$torrent_table.find('tr.torrent, tr.rowb, tr.rowa').each(function () {
                var $row = jQuery(this);

                var src = self.get_image_src($row);
                if (src === undefined) {
                    src = ''; // '/static/common/noartwork/noimage.png';
                }

                // Apply host rewrites first so subsequent logic uses the new host
                src = self.rewrite_host(src);

                // Use the instance's image size selector
                var new_src = self.rewrite_by_image_size(src, self.image_size);
                if (new_src) {
                    src = new_src;
                }

                // NEW: decide placeholder sizing (Thumbnail => small=true; Medium/Full => small=false)
                var small = String(self.image_size).toLowerCase() === 'thumbnail';

                var $img = self.create_img(src, small);
                $img.data('row', $row);
                self.images.push($img);
                self.attach_image($row, $img);
                self.fix_title($row);
            });
        };


        this.visible_area = function () {
            if (!self._$window) self._$window = jQuery(window);
            var $window = self._$window;
            var y = $window.scrollTop();
            var height = $window.height();
            return [y, height];
        };

        this.on_scroll_event = function () {
            self.load_next_image();
        };





    // Safety net: if a completion signal is ever lost (host hangs, extension quirk),
    // unstick the scheduler instead of leaving the rest of the page blank.
    this._startWatchdog = function () {
        if (self._watchdogId !== null) return;
        self._lastProgressAt = self._lastProgressAt || Date.now();
        self._watchdogId = setInterval(function () {
            const pendingLeft = self._pending ? self._pending.length : (self.images.length - self.image_index);
            if (pendingLeft <= 0 && !self._activeLoads && !self._seqBusy) {
                self._stopWatchdog();
                return;
            }
            const idleFor = Date.now() - (self._lastProgressAt || 0);
            const limit = Math.max(15000, (self.stall_timeout_ms || 6000) * 3);
            if (idleFor < limit) return;
            if (window.ldtDebugLog) window.ldtDebugLog('error', 'Scheduler stalled for ' + idleFor + 'ms - forcing recovery');
            self._lastProgressAt = Date.now();
            self._activeLoads = 0;
            self._hostLoads = Object.create(null);
            self._seqBusy = false;
            if (self._seqTimerId !== null) { clearTimeout(self._seqTimerId); self._seqTimerId = null; }
            self.load_next_image(true);
        }, 5000);
    };

    this._stopWatchdog = function () {
        if (self._watchdogId !== null) { clearInterval(self._watchdogId); self._watchdogId = null; }
    };

    this.load_next_image = function (force_check) {
        if (self.sequential_load) {
            self._activeLoads = self._activeLoads || 0;
            const concurrent = self.concurrent_limit || 1;
            self._startWatchdog();

            if (concurrent > 1) {
                // Re-entrancy safe pump: show_img can complete synchronously (skipped rows,
                // blacklisted hosts, cache hits) which would otherwise recurse deeply.
                if (self._pumping) { self._pumpAgain = true; return; }
                self._pumping = true;
                // Pending queue lets us skip past images whose HOST is already saturated and
                // start a different host instead, rather than head-of-line blocking.
                if (!self._pending) self._pending = self.images.slice(self.image_index);
                const perHost = self.per_host_limit || 1;
                try {
                    do {
                        self._pumpAgain = false;
                        while (self._pending.length && self._activeLoads < concurrent) {
                            // Find the first queued image whose host has spare capacity.
                            let pick = -1;
                            for (let i = 0; i < self._pending.length; i++) {
                                const host = self._hostKey(self._pending[i].data('src'));
                                if ((self._hostLoads[host] || 0) < perHost) { pick = i; break; }
                            }
                            if (pick === -1) break; // every pending host is at capacity

                            const $img = self._pending.splice(pick, 1)[0];
                            const host = self._hostKey($img.data('src'));
                            self._hostLoads[host] = (self._hostLoads[host] || 0) + 1;
                            self.image_index = self.images.length - self._pending.length;
                            self._activeLoads++;
                            const onDone = function () {
                                $img.off('tnDone', onDone);
                                self._activeLoads = Math.max(0, self._activeLoads - 1);
                                self._hostLoads[host] = Math.max(0, (self._hostLoads[host] || 1) - 1);
                                self._lastProgressAt = Date.now();
                                self.progress_set_value(self.image_index / self.images.length);
                                self.load_next_image(true);
                            };
                            $img.one('tnDone', onDone);
                            self._lastProgressAt = Date.now();
                            self.show_img($img);
                        }
                    } while (self._pumpAgain);
                } finally {
                    self._pumping = false;
                }
                if (!self._pending.length && !self._activeLoads) self.detach_scroll_event();
                return;
            }

            // Single-worker sequential
            if (self._seqTimerId !== null || self._seqBusy) return;
            if (self.image_index < self.images.length) {
                const $currentImg = self.images[self.image_index];
                self.image_index++;
                self._seqBusy = true;
                const onDone = function () {
                    $currentImg.off('tnDone', onDone);
                    self._seqBusy = false;
                    self._lastProgressAt = Date.now();
                    self.progress_set_value(self.image_index / self.images.length);
                    const gap = self.sequential_load_delay_ms || 0;
                    self._seqTimerId = setTimeout(() => {
                        self._seqTimerId = null;
                        self.load_next_image(true);
                    }, gap);
                };
                $currentImg.one('tnDone', onDone);
                self._lastProgressAt = Date.now();
                self.show_img($currentImg);
            } else {
                self.detach_scroll_event();
            }
            return;
        }

        // LAZY-IN-VIEWPORT MODE
        if (self.image_index < self.images.length) {
            const nextImg = self.images[self.image_index];
            const [y, height] = self.visible_area();
            const bottomLimit = y + height * (1 + self.preload_ratio);
            const imgEl = nextImg[0];
            const imgTop = imgEl ? imgEl.getBoundingClientRect().top + window.scrollY : 0;
            if (bottomLimit >= imgTop) {
                self.show_img(nextImg);
                self.image_index++;
                self.progress_set_value(self.image_index / self.images.length);
                self.load_next_image(true);
        } else if (force_check) {
            setTimeout(self.load_next_image, 0);
        }
    } else {
        self.detach_scroll_event();
    }
    };




        this.progress_set_value = function (value) {
            progress && progress.set_value(value);
        };

        this.progress_hide = function () {
            progress && progress.hide();
        };

        this.attach_scroll_event = function () {
            jQuery(document).on('scroll resize', self.on_scroll_event);
        };

        this.detach_scroll_event = function () {
            jQuery(document).off('scroll resize', self.on_scroll_event);
            self._stopWatchdog();
            self.progress_hide();
            const delay = self.auto_refresh_failed_after_ms || 0;
            const pendingLeft = self._pending ? self._pending.length : (self.images.length - self.image_index);
            if (pendingLeft > 0) return;
            if (window.ldtDebugLog) {
                window.ldtDebugLog('loading', '================================================');
                window.ldtDebugLog('loading', '⏹️ - Finished Image Processing (Initial Pass)');
                window.ldtDebugLog('loading', '================================================');
            }
            setTimeout(() => {
                if (window.ldtDebugLog) window.ldtDebugLog('settings', 'Auto-refresh triggered');
                try { self.refreshFailedThumbnails(); } catch (e) {}
            }, delay);
        };


        // Refresh only failed or stalled thumbnails
        this.refreshFailedThumbnails = function () {
            const queue = [];
            self.images.forEach($img => {
                const src = $img.data('src');
                const el = $img[0];
                const isGood = (el && el.complete && el.naturalWidth > 0) || $img.data('loaded');
                if (isGood) {
                    $img.off('error.lazyRetry load.lazyRetry').data('isLoading', false);
                    return;
                }
                if (self.isBlacklisted(src)) {
                    $img.prop('src', self.block_placeholder_data_uri(max_image_size)).addClass('tn-blocked');
                    return;
                }
                if ($img.hasClass('tn-failed') || $img.hasClass('tn-stalled') || $img.data('retryCount') >= self.max_retry_attempts) {
                    self.clearImageState($img);
                    $img.data('retryCount', 0)
                        .removeClass('tn-failed tn-stalled tn-blocked')
                        .off('error.lazyRetry load.lazyRetry')
                        .data('isLoading', false)
                        .removeData('loaded')
                        .removeData('doneFired')
                        .removeData('blobFetchInFlight')
                        .removeData('blobTried')
                        .removeData('scrapedOnce')
                        .removeData('first404Done');
                    queue.push($img);
                }
            });
            (function processNext(i) {
                if (i >= queue.length) return;
                const $img = queue[i];
                // show_img owns handler arming + blob fallback; never bypass it.
                self.show_img($img);
                const gap = self.sequential_load_delay_ms || 0;
                setTimeout(() => processNext(i + 1), gap);
            })(0);
        };


        this.replace_categories = function () {
            if (window.location.hostname.indexOf('empornium.') !== -1 ||
                window.location.hostname.indexOf('cheggit.') !== -1)
                self.$torrent_table.addClass('overlay-category-small');
            self.$torrent_table.addClass('overlay-category');
        };

        this.remove_categories = function () {
            self.$torrent_table.addClass('remove-category');
        };

        this.custom_category_overlay = function () {
            if (window.location.hostname.indexOf('empornium.') !== -1 ||
                window.location.hostname.indexOf('cheggit.') !== -1)
                self.$torrent_table.addClass('custom-category-overlay-small');
            self.$torrent_table.addClass('custom-category-overlay');

            // Transform category text: replace dots with spaces and title case
            const formatCategoryText = (text) => {
                if (!text) return text;
                return text.replace(/\./g, ' ').split(' ').map(word =>
                    word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
                ).join(' ');
            };

            // Apply formatting to all category divs
            self.$torrent_table.find('td > div[title], .cats_col > div, .cats_cols > div').each(function() {
                const $el = jQuery(this);
                const title = $el.attr('title');
                if (title) {
                    $el.text(formatCategoryText(title));
                }
            });
        };


        this.init = function () {
            self.$torrent_table = jQuery('.torrent_table, #torrent_table, .request_table, #request_table');
            if (window.ldtDebugLog) {
                const mode = self.sequential_load ? (self.concurrent_limit > 1 ? `Sequential+ (workers=${self.concurrent_limit})` : 'Sequential') : 'Lazy';
                window.ldtDebugLog('loading', '================================================');
                window.ldtDebugLog('loading', `▶️ - Starting Image Processing (${mode})`);
                window.ldtDebugLog('loading', '================================================');
            }
            if (replace_categories) self.replace_categories();
            if (remove_categories) self.remove_categories();
            if (custom_category_overlay && !remove_categories) self.custom_category_overlay();
            self.attach_thumbnails();
            self.load_next_image();
            self.sequential_load ? self.detach_scroll_event() : self.attach_scroll_event();

            // Observe for unhide events on rows
            if (self.$torrent_table && self.$torrent_table.length) {
                new MutationObserver(mutations => {
                    for (const m of mutations) {
                        if (m.type !== 'attributes') continue;
                        const row = m.target;
                        if (!row.matches || !row.matches('tr.torrent')) continue;
                        if (row.offsetParent !== null && row.offsetWidth > 0 && row.offsetHeight > 0) {
                            const $img = self.images.find($i => $i.data('row') && $i.data('row')[0] === row);
                            if ($img && !$img.data('loaded') && !$img.data('isLoading')) self.show_img($img);
                        }
                    }
                }).observe(self.$torrent_table[0], { subtree: true, attributes: true, attributeFilter: ['style', 'class'] });
            }
        };


        this.init();
    }

    function create_backend(replace_categories) {
        return new ImagesFromHover(replace_categories);
    }

    // Insert full-feature LDT settings UI (expanded controls + persistence)
    (function addLDTConfigUI() {
        try {
            const hasGM = typeof GM_getValue === 'function' && typeof GM_setValue === 'function';

            // Defaults mirror the script's top-level defaults
            const DEFAULTS = {
                max_thumb: 250,
                image_size: 'Medium',
                replace_categories: true,
                remove_categories: false,
                preserve_animated_images: true,
                disable_site_hover_images: true,
                enable_fullsize_on_hover: true,
                max_retry_attempts: 10,
                retry_delay_ms: 1000,
                // Sequential mode can be 'off' (lazy), 'sequential' (single-worker), or 'sequential_plus' (concurrent workers)
                sequential_mode: 'sequential',
                sequential_load_delay_ms: 300,
                auto_refresh_failed_after_ms: 2500,
                stall_timeout_ms: 4000,
                enable_image_caching: true,
                max_cached_images: 100,
                cache_via_blob: false,
                referrer_hosts: '',
                concurrent_active_loads: 8,
                per_host_concurrent_loads: 6
            };

            // Unified persistence layer (handles both GM and localStorage)
            const persistence = {
                get: (key, def) => hasGM ? GM_getValue(key, def) : (localStorage.getItem(key) ?? def),
                set: (key, val) => { if (hasGM) GM_setValue(key, val); else localStorage.setItem(key, String(val)); },
                readBool: (key, def) => { const v = persistence.get(key, def); return v === true || v === 'true' || v === 1 || v === '1'; },
                readNum: (key, def) => { const v = persistence.get(key, def); return v === null || v === undefined ? Number(def) : Number(v); },
                readStr: (key, def) => { const v = persistence.get(key, def); return v || def; },
                // Batch save for all keys
                saveAll: (obj) => { for (const [k, v] of Object.entries(obj)) persistence.set(k, v); }
            };

            // Load persisted values
            let ldt_max_thumb = persistence.readNum('ldt_max_thumb', DEFAULTS.max_thumb);
            if (!Number.isFinite(ldt_max_thumb) || ldt_max_thumb <= 0) ldt_max_thumb = DEFAULTS.max_thumb;
            let ldt_image_size = persistence.readStr('ldt_image_size', DEFAULTS.image_size);
            let ldt_replace_categories = persistence.readBool('ldt_replace_categories', DEFAULTS.replace_categories);
            let ldt_remove_categories = persistence.readBool('ldt_remove_categories', DEFAULTS.remove_categories);
            let ldt_custom_category_overlay = persistence.readBool('ldt_custom_category_overlay', DEFAULTS.custom_category_overlay);
            let ldt_preserve_animated = persistence.readBool('ldt_preserve_animated', DEFAULTS.preserve_animated_images);
            let ldt_disable_site_hover = persistence.readBool('ldt_disable_site_hover', DEFAULTS.disable_site_hover_images);
            let ldt_enable_fullsize_on_hover = persistence.readBool('ldt_enable_fullsize_on_hover', DEFAULTS.enable_fullsize_on_hover);
            let ldt_max_retries = persistence.readNum('ldt_max_retry_attempts', DEFAULTS.max_retry_attempts);
            let ldt_retry_delay = persistence.readNum('ldt_retry_delay_ms', DEFAULTS.retry_delay_ms);
            // NEW: use a string mode for sequential behavior
            let ldt_sequential_mode = persistence.readStr('ldt_sequential_mode', DEFAULTS.sequential_mode);
            let ldt_sequential_delay = persistence.readNum('ldt_sequential_load_delay_ms', DEFAULTS.sequential_load_delay_ms);
            let ldt_auto_refresh_failed = persistence.readNum('ldt_auto_refresh_failed_after_ms', DEFAULTS.auto_refresh_failed_after_ms);
            let ldt_stall_timeout = persistence.readNum('ldt_stall_timeout_ms', DEFAULTS.stall_timeout_ms);
            let ldt_enable_image_caching = persistence.readBool('ldt_enable_image_caching', DEFAULTS.enable_image_caching);
            let ldt_max_cached_images = persistence.readNum('ldt_max_cached_images', DEFAULTS.max_cached_images);
            let ldt_cache_via_blob = persistence.readBool('ldt_cache_via_blob', DEFAULTS.cache_via_blob);
            let ldt_referrer_hosts = persistence.get('ldt_referrer_hosts', DEFAULTS.referrer_hosts);
            let ldt_concurrent_loads = persistence.readNum('ldt_concurrent_active_loads', DEFAULTS.concurrent_active_loads);
            if (!Number.isFinite(ldt_concurrent_loads) || ldt_concurrent_loads < 1) ldt_concurrent_loads = DEFAULTS.concurrent_active_loads;
            let ldt_per_host_loads = persistence.readNum('ldt_per_host_concurrent_loads', DEFAULTS.per_host_concurrent_loads);
            if (!Number.isFinite(ldt_per_host_loads) || ldt_per_host_loads < 1) ldt_per_host_loads = DEFAULTS.per_host_concurrent_loads;

            // Determine where to place the link: reuse existing menu/list so it inherits styling
            function addSettingsLink() {
                const candidates = [document.querySelector('#major_stats'), document.querySelector('#header'), document.querySelector('body > header'), document.querySelector('.page_nav'), document.querySelector('.nav'), document.querySelector('#navigation'), document.body].filter(Boolean);
                const container = candidates[0] || document.body;
                const profileLI = container.querySelector('a[href*="user.php"]')?.closest('li');
                const targetUL = profileLI?.parentElement?.tagName === 'UL' ? profileLI.parentElement : container.querySelector('ul');

                const li = document.createElement('li'); li.className = 'brackets ldt-config-li';
                const a = document.createElement('a'); a.href = '#'; a.className = 'ldt-config-link'; a.textContent = '⛭ LDT'; a.title = 'Luminance Direct Thumbnails - Settings';
                a.style.padding = '0 6px';
                a.addEventListener('click', (ev) => { ev.preventDefault(); openConfigModal(); });
                li.appendChild(a);

                if (targetUL && profileLI) targetUL.insertBefore(li, profileLI);
                else if (targetUL) targetUL.insertBefore(li, targetUL.firstChild);
            }
            addSettingsLink();

            // Build modal (hidden initially)

    const modalBg = document.createElement('div');
    modalBg.id = 's-conf-background-ldt';
    modalBg.style.display = 'none';

modalBg.innerHTML = `
<div id="s-conf-wrapper-ldt">
    <h1>Luminance Direct Thumbnails+ Settings</h1>

    <div class="ldt-section">
        <h2>Image Display Options</h2>
        <div class="ldt-grid">
            <div class="ldt-row"><label title="Maximum height and width for thumbnails (px)"><span class="ldt-label-text">Image Size (Max)</span> <input id="ldt-size-input" class="ldt-number" type="number" min="1" value="${ldt_max_thumb}"></label></div>
            <div class="ldt-row"><label title="Download smaller image sizes. Experimental - may reduce performance"><span class="ldt-label-text">Image Quality</span> <select id="ldt-image-size-select" class="ldt-select"><option value="Thumbnail">Thumbnail</option><option value="Medium">Medium</option><option value="Full">Full</option></select></label></div>
            <div class="ldt-row"><label title="Keep animated images full size to preserve animation"><input id="ldt-preserve-animated" type="checkbox"> Preserve Animated (GIF/WebP)</label></div>
            <div class="ldt-row"><label title="Disable site hover images to reduce redundancy"><input id="ldt-disable-hover" type="checkbox"> Disable Site Hover</label></div>
            <div class="ldt-row"><label title="Show full-size image when hovering the magnifying glass icon"><input id="ldt-enable-fullsize-hover" type="checkbox"> Enable Full Size Image on Hover</label></div>
            <div class="ldt-row"><label title="Place thumbnails inside the category column"><input id="ldt-replace-cats" type="checkbox"> Replace Categories</label></div>
            <div class="ldt-row"><label title="Hide category names entirely"><input id="ldt-remove-cats" type="checkbox"> Remove Categories</label></div>
            <div class="ldt-row"><label title="Apply custom styling to category overlay"><input id="ldt-custom-cat-overlay" type="checkbox"> Custom Category Overlay</label></div>
        </div>
    </div>

    <div class="ldt-section">
        <h2>Retry / Timeout Options</h2>
        <div class="ldt-grid">
            <div class="ldt-row"><label title="Maximum number of retries for fetching images"><span class="ldt-label-text">Max Retry Attempts</span> <input id="ldt-max-retries" class="ldt-number" type="number" min="0" value="${ldt_max_retries}"></label></div>
            <div class="ldt-row"><label title="Delay between image load retries (milliseconds)"><span class="ldt-label-text">Retry Delay (ms)</span> <input id="ldt-retry-delay" class="ldt-number" type="number" min="0" value="${ldt_retry_delay}"></label></div>
            <div class="ldt-row"><label title="Off=lazy, Sequential=1 worker, Sequential+=concurrent"><span class="ldt-label-text">Loading Mode</span> <select id="ldt-sequential-mode" class="ldt-select"><option value="off">Off (Lazy)</option><option value="sequential">Sequential (1 worker)</option><option value="sequential_plus">Sequential+ (concurrent)</option></select></label></div>
            <div class="ldt-row"><label title="Delay between sequential image loads (milliseconds)"><span class="ldt-label-text">Sequential Delay (ms)</span> <input id="ldt-seq-delay" class="ldt-number" type="number" min="0" value="${ldt_sequential_delay}"></label></div>
            <div class="ldt-row"><label title="Sequential+ only: total images loading at once across all hosts"><span class="ldt-label-text">Concurrent Loads</span> <input id="ldt-concurrent-loads" class="ldt-number" type="number" min="1" value="${ldt_concurrent_loads}"></label></div>
            <div class="ldt-row"><label title="Max simultaneous loads per image host. Lower this only if a host rate-limits you; too low slows single-host sites."><span class="ldt-label-text">Per-Host Loads</span> <input id="ldt-per-host-loads" class="ldt-number" type="number" min="1" value="${ldt_per_host_loads}"></label></div>
            <div class="ldt-row"><label title="Auto-retry failed thumbnails after this delay"><span class="ldt-label-text">Auto-Refresh Failed (ms)</span> <input id="ldt-auto-refresh-failed" class="ldt-number" type="number" min="0" value="${ldt_auto_refresh_failed}"></label></div>
            <div class="ldt-row"><label title="Mark image stalled if not loaded by this time"><span class="ldt-label-text">Image Timeout (ms)</span> <input id="ldt-stall-timeout" class="ldt-number" type="number" min="0" value="${ldt_stall_timeout}"></label></div>
        </div>
    </div>

    <div class="ldt-section">
        <h2>Image Caching Options</h2>
        <div class="ldt-grid">
            <div class="ldt-row"><label title="Cache images in IndexedDB for faster reloads"><input id="ldt-enable-image-caching" type="checkbox"> Enable Image Caching</label></div>
            <div class="ldt-row"><label title="Required for caching cross-origin hosts, but SLOWER on first load (bypasses the browser image pipeline and HTTP cache). Only enable if you revisit the same pages often."><input id="ldt-cache-via-blob" type="checkbox"> Blob Cache (slower first load)</label></div>
            <div class="ldt-row"><label title="Maximum number of images to store in cache"><span class="ldt-label-text">Max Cached Images</span> <input id="ldt-max-cached-images" class="ldt-number" type="number" min="1" value="100"></label></div>
            <div class="ldt-row"><input id="ldt-clear-image-cache" type="button" value="Clear Image Cache"></div>
        </div>
    </div>

    <div class="ldt-section">
        <h2>Misc Options</h2>
        <div class="ldt-row"><label for="ldt-referrer-hosts">Send site origin as referrer to image hosts (including subdomains; separate hostnames with semicolons)</label>
            <input id="ldt-referrer-hosts" type="text" style="width:100%; box-sizing:border-box;" placeholder="luminapix.eu; example.com">
        </div>
        <div class="ldt-note">Requests to listed hosts send the site origin; other thumbnails send no referrer. Redirects may forward the origin. Secure-to-insecure requests do not send a referrer.</div>
        <div class="ldt-grid">
            <div class="ldt-row"><input id="ldt-debug-console-btn" type="button" value="🐛 Debug Console"></div>
            <div class="ldt-row"><label>Reserved for future use</label></div>
        </div>
        <div class="ldt-note">
            💡 Tip: Use the 'Refresh TN' button to manually retry all thumbnails at any time.
        </div>
    </div>

    <div class="s-conf-buttons-ldt">
        <input id="s-conf-save-general-ldt" class="s-conf-save-ldt" type="button" value="Save Settings">
        <input id="s-conf-close-ldt" class="s-conf-close-ldt" type="button" value="Close">
    </div>
</div>
`;

    document.body.appendChild(modalBg);

    // Debug Console Popup Modal
    const debugModal = document.createElement('div');
    debugModal.id = 'ldt-debug-modal-bg';
    debugModal.style.display = 'none';
    debugModal.style.position = 'fixed';
    debugModal.style.top = '0';
    debugModal.style.bottom = '0';
    debugModal.style.left = '0';
    debugModal.style.right = '0';
    debugModal.style.zIndex = '2000';
    debugModal.style.backgroundColor = 'rgba(50,50,50,0.6)';
    debugModal.innerHTML = `
<div id="ldt-debug-wrapper" style="background:#eee; color:#444; position:relative; width:80%; min-width:500px; max-width:600px; min-height:200px; overflow:hidden; margin:50px auto; font-size:14px; padding:15px 20px; border-radius:12px; box-shadow:0 0 20px rgba(0,0,0,0.6); max-height:90vh; overflow-y:auto; z-index:9999;">
    <h1 style="margin:0 0 12px 0; color:#333; font-size:18px;">Debug Console Settings</h1>
    <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
        <input id="ldt-debug-enabled" type="checkbox" style="width:16px; height:16px;">
        <span>Enable debug logging</span>
    </label>
    <p>Messages appear in the browser developer console with the [LDT] prefix.</p>
    <div style="margin:12px 0;">
        <h2 style="margin:10px 0 8px 0; color:#333; padding:0px 0px 0px 10px; font-size:14px; font-weight:bold;">Debug Categories</h2>
        <div style="display:flex; flex-direction:column; gap:8px; padding:10px 0;">
            <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
                <input id="ldt-debug-settings" type="checkbox" style="width:16px; height:16px;"> 
                <span>Settings (initialization, persistence, config)</span>
            </label>
            <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
                <input id="ldt-debug-loading" type="checkbox" style="width:16px; height:16px;"> 
                <span>Loading (image lifecycle, begin/finish, wait, retry)</span>
            </label>
            <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
                <input id="ldt-debug-caching" type="checkbox" style="width:16px; height:16px;"> 
                <span>Caching (IndexedDB operations)</span>
            </label>
            <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
                <input id="ldt-debug-network" type="checkbox" style="width:16px; height:16px;"> 
                <span>Network (HTTP probes, fallbacks)</span>
            </label>
            <label style="display:flex; align-items:center; gap:8px; cursor:pointer;">
                <input id="ldt-debug-errors" type="checkbox" style="width:16px; height:16px;"> 
                <span>Errors (warnings and error messages)</span>
            </label>
        </div>
    </div>
    <div style="border-top:1px solid #999; padding-top:12px; display:flex; justify-content:center; gap:12px; margin-top:12px;">
        <input id="ldt-debug-save" type="button" value="Save" style="background:#cfcfcf; padding:6px 16px; border:1px solid #777; border-radius:6px; cursor:pointer; font-size:12px;">
        <input id="ldt-debug-close" type="button" value="Close" style="background:#cfcfcf; padding:6px 16px; border:1px solid #777; border-radius:6px; cursor:pointer; font-size:12px;">
    </div>
</div>
`;
    document.body.appendChild(debugModal);

    const openConfigModal = () => modalBg.style.display = 'block';
    const closeConfigModal = () => modalBg.style.display = 'none';
    const openDebugModal = () => debugModal.style.display = 'block';
    const closeDebugModal = () => debugModal.style.display = 'none';

    // Close modals when clicking outside
    modalBg.addEventListener('click', (e) => { if (e.target === modalBg) closeConfigModal(); });
    debugModal.addEventListener('click', (e) => { if (e.target === debugModal) closeDebugModal(); });

    // Handle info icon tooltips using native title attributes
    // (no custom tooltip needed - browser handles title attribute tooltips natively)




            // cache controls
            const closeBtn = modalBg.querySelector('#s-conf-close-ldt');
            const saveBtn = modalBg.querySelector('#s-conf-save-general-ldt');
            const sizeInput = modalBg.querySelector('#ldt-size-input');
            const sizeSelect = modalBg.querySelector('#ldt-image-size-select');
            const preserveCheckbox = modalBg.querySelector('#ldt-preserve-animated');
            const disableHoverCheckbox = modalBg.querySelector('#ldt-disable-hover');
            const enableFullsizeHoverCheckbox = modalBg.querySelector('#ldt-enable-fullsize-hover');
            const replaceCatsCheckbox = modalBg.querySelector('#ldt-replace-cats');
            const removeCatsCheckbox = modalBg.querySelector('#ldt-remove-cats');
            const customCatOverlayCheckbox = modalBg.querySelector('#ldt-custom-cat-overlay');
            const maxRetriesInput = modalBg.querySelector('#ldt-max-retries');
            const retryDelayInput = modalBg.querySelector('#ldt-retry-delay');
            // NEW: select for mode
            const sequentialModeSelect = modalBg.querySelector('#ldt-sequential-mode');
            const seqDelayInput = modalBg.querySelector('#ldt-seq-delay');
            const autoRefreshInput = modalBg.querySelector('#ldt-auto-refresh-failed');
            const stallTimeoutInput = modalBg.querySelector('#ldt-stall-timeout');
            const enableImageCachingCheckbox = modalBg.querySelector('#ldt-enable-image-caching');
            const maxCachedImagesInput = modalBg.querySelector('#ldt-max-cached-images');
            const cacheViaBlobCheckbox = modalBg.querySelector('#ldt-cache-via-blob');
            const concurrentLoadsInput = modalBg.querySelector('#ldt-concurrent-loads');
            const perHostLoadsInput = modalBg.querySelector('#ldt-per-host-loads');
            const clearCacheBtn = modalBg.querySelector('#ldt-clear-image-cache');
            const debugConsoleBtn = modalBg.querySelector('#ldt-debug-console-btn');
            const referrerHostsInput = modalBg.querySelector('#ldt-referrer-hosts');

            // Debug modal elements
            const debugEnabledCheckbox = debugModal.querySelector('#ldt-debug-enabled');
            const debugSettingsCheckbox = debugModal.querySelector('#ldt-debug-settings');
            const debugLoadingCheckbox = debugModal.querySelector('#ldt-debug-loading');
            const debugCachingCheckbox = debugModal.querySelector('#ldt-debug-caching');
            const debugNetworkCheckbox = debugModal.querySelector('#ldt-debug-network');
            const debugErrorsCheckbox = debugModal.querySelector('#ldt-debug-errors');
            const debugSaveBtn = debugModal.querySelector('#ldt-debug-save');
            const debugCloseBtn = debugModal.querySelector('#ldt-debug-close');

            if (closeBtn) closeBtn.addEventListener('click', closeConfigModal);

            // initialize controls from persisted values
            if (sizeInput) sizeInput.value = ldt_max_thumb;
            if (sizeSelect) sizeSelect.value = ldt_image_size || DEFAULTS.image_size;
            if (preserveCheckbox) preserveCheckbox.checked = !!ldt_preserve_animated;
            if (disableHoverCheckbox) disableHoverCheckbox.checked = !!ldt_disable_site_hover;
            if (enableFullsizeHoverCheckbox) enableFullsizeHoverCheckbox.checked = !!ldt_enable_fullsize_on_hover;
            if (replaceCatsCheckbox) replaceCatsCheckbox.checked = !!ldt_replace_categories;
            if (removeCatsCheckbox) removeCatsCheckbox.checked = !!ldt_remove_categories;
            if (customCatOverlayCheckbox) customCatOverlayCheckbox.checked = !!ldt_custom_category_overlay;
            if (maxRetriesInput) maxRetriesInput.value = Number.isFinite(ldt_max_retries) ? ldt_max_retries : DEFAULTS.max_retry_attempts;
            if (retryDelayInput) retryDelayInput.value = Number.isFinite(ldt_retry_delay) ? ldt_retry_delay : DEFAULTS.retry_delay_ms;
            // initialize selected mode
            if (sequentialModeSelect) sequentialModeSelect.value = ldt_sequential_mode || DEFAULTS.sequential_mode;
            if (seqDelayInput) seqDelayInput.value = Number.isFinite(ldt_sequential_delay) ? ldt_sequential_delay : DEFAULTS.sequential_load_delay_ms;
            if (autoRefreshInput) autoRefreshInput.value = Number.isFinite(ldt_auto_refresh_failed) ? ldt_auto_refresh_failed : DEFAULTS.auto_refresh_failed_after_ms;
            if (stallTimeoutInput) stallTimeoutInput.value = Number.isFinite(ldt_stall_timeout) ? ldt_stall_timeout : DEFAULTS.stall_timeout_ms;
            if (enableImageCachingCheckbox) enableImageCachingCheckbox.checked = !!ldt_enable_image_caching;
            if (maxCachedImagesInput) maxCachedImagesInput.value = Number.isFinite(ldt_max_cached_images) ? ldt_max_cached_images : DEFAULTS.max_cached_images;
            if (cacheViaBlobCheckbox) cacheViaBlobCheckbox.checked = !!ldt_cache_via_blob;
            if (concurrentLoadsInput) concurrentLoadsInput.value = ldt_concurrent_loads;
            if (perHostLoadsInput) perHostLoadsInput.value = ldt_per_host_loads;
            if (referrerHostsInput) referrerHostsInput.value = ldt_referrer_hosts;

            if (saveBtn) saveBtn.addEventListener('click', () => {
                try {
                    const referrerHosts = parseReferrerHosts(referrerHostsInput ? referrerHostsInput.value : ldt_referrer_hosts);
                    const invalidHost = referrerHosts.find(host => !validReferrerHost(host));
                    if (invalidHost) {
                        alert('Invalid referrer host: ' + invalidHost + '. Enter hostnames only, separated by semicolons.');
                        return;
                    }
                    ldt_referrer_hosts = referrerHosts.join('; ');
                    // Read values from controls
                    const v_size = Number(sizeInput?.value) || DEFAULTS.max_thumb;
                    ldt_max_thumb = v_size > 0 ? Math.floor(v_size) : DEFAULTS.max_thumb;
                    ldt_image_size = sizeSelect ? (sizeSelect.value || DEFAULTS.image_size) : DEFAULTS.image_size;
                    ldt_preserve_animated = !!preserveCheckbox?.checked;
                    ldt_disable_site_hover = !!disableHoverCheckbox?.checked;
                    ldt_enable_fullsize_on_hover = !!enableFullsizeHoverCheckbox?.checked;
                    ldt_replace_categories = !!replaceCatsCheckbox?.checked;
                    ldt_remove_categories = !!removeCatsCheckbox?.checked;
                    ldt_custom_category_overlay = !!customCatOverlayCheckbox?.checked;
                    ldt_max_retries = Number(maxRetriesInput?.value) || DEFAULTS.max_retry_attempts;
                    ldt_retry_delay = Number(retryDelayInput?.value) || DEFAULTS.retry_delay_ms;
                    // Read mode from select
                    ldt_sequential_mode = sequentialModeSelect ? (sequentialModeSelect.value || DEFAULTS.sequential_mode) : DEFAULTS.sequential_mode;
                    ldt_sequential_delay = Number(seqDelayInput?.value) || DEFAULTS.sequential_load_delay_ms;
                    ldt_auto_refresh_failed = Number(autoRefreshInput?.value) || DEFAULTS.auto_refresh_failed_after_ms;
                    ldt_stall_timeout = Number(stallTimeoutInput?.value) || DEFAULTS.stall_timeout_ms;
                    ldt_enable_image_caching = !!enableImageCachingCheckbox?.checked;
                    ldt_max_cached_images = Number(maxCachedImagesInput?.value) || DEFAULTS.max_cached_images;
                    ldt_cache_via_blob = !!cacheViaBlobCheckbox?.checked;
                    ldt_concurrent_loads = Math.max(1, Number(concurrentLoadsInput?.value) || DEFAULTS.concurrent_active_loads);
                    ldt_per_host_loads = Math.max(1, Number(perHostLoadsInput?.value) || DEFAULTS.per_host_concurrent_loads);

                    // Persist all values at once using unified persistence layer
                    persistence.saveAll({
                        'ldt_max_thumb': ldt_max_thumb,
                        'ldt_image_size': ldt_image_size,
                        'ldt_preserve_animated': ldt_preserve_animated,
                        'ldt_disable_site_hover': ldt_disable_site_hover,
                        'ldt_enable_fullsize_on_hover': ldt_enable_fullsize_on_hover,
                        'ldt_replace_categories': ldt_replace_categories,
                        'ldt_remove_categories': ldt_remove_categories,
                        'ldt_custom_category_overlay': ldt_custom_category_overlay,
                        'ldt_max_retry_attempts': ldt_max_retries,
                        'ldt_retry_delay_ms': ldt_retry_delay,
                        'ldt_sequential_mode': ldt_sequential_mode,
                        'ldt_sequential_load_delay_ms': ldt_sequential_delay,
                        'ldt_auto_refresh_failed_after_ms': ldt_auto_refresh_failed,
                        'ldt_stall_timeout_ms': ldt_stall_timeout,
                        'ldt_enable_image_caching': ldt_enable_image_caching,
                        'ldt_max_cached_images': ldt_max_cached_images,
                        'ldt_cache_via_blob': ldt_cache_via_blob,
                        'ldt_referrer_hosts': ldt_referrer_hosts,
                        'ldt_concurrent_active_loads': ldt_concurrent_loads,
                        'ldt_per_host_concurrent_loads': ldt_per_host_loads
                    });

                    // Attempt to apply to running instance if available
                    try {
                        const inst = window.lazyThumbsInstance;
                        if (inst) {
                            inst.image_size = ldt_image_size;
                            // preserve animated flag (instance uses preserve_animated_images property)
                            inst.preserve_animated_images = ldt_preserve_animated;
                            inst.max_retry_attempts = ldt_max_retries;
                            inst.retry_delay_ms = ldt_retry_delay;
                            inst.sequential_load = ldt_sequential_mode !== 'off';
                            if (ldt_sequential_mode === 'sequential') inst.concurrent_limit = 1;
                            else inst.concurrent_limit = ldt_concurrent_loads;
                            inst.per_host_limit = ldt_per_host_loads;
                            inst.cache_via_blob = ldt_cache_via_blob;
                            inst.referrer_hosts = referrerHosts;
                            inst.sequential_load ? inst.detach_scroll_event() : inst.attach_scroll_event();
                            inst.sequential_load_delay_ms = ldt_sequential_delay;
                            inst.auto_refresh_failed_after_ms = ldt_auto_refresh_failed;
                            inst.stall_timeout_ms = ldt_stall_timeout;
                            // Update displayed image constraints
                            inst.images.forEach($img => $img.css({'max-width': ldt_max_thumb + 'px', 'max-height': ldt_max_thumb + 'px'}));
                            // Update table classes
                            if (inst.$torrent_table && inst.$torrent_table.length) {
                                inst.$torrent_table.toggleClass('overlay-category', ldt_replace_categories)
                                    .toggleClass('remove-category', ldt_remove_categories)
                                    .toggleClass('custom-category-overlay', ldt_custom_category_overlay && !ldt_remove_categories);
                                if (/empornium\.|cheggit\./.test(window.location.hostname)) {
                                    inst.$torrent_table.toggleClass('overlay-category-small', ldt_replace_categories)
                                        .toggleClass('custom-category-overlay-small', ldt_custom_category_overlay && !ldt_remove_categories);
                                }
                            }
                            if (!inst.sequential_load) inst.load_next_image(true);
                            else if (inst._seqTimerId) { clearTimeout(inst._seqTimerId); inst._seqTimerId = null; }
                        }
                    } catch (e) { /* non-fatal */ }

                    // Note: disabling site hover images requires reload to re-run the MutationObserver; we persist the choice
                } catch (e) {
                    if (window.ldtDebugLog) window.ldtDebugLog('error', 'LDT save failed: ' + e.message);
                }

                closeConfigModal();
                
                // Refresh page to apply settings
                setTimeout(() => { location.reload(); }, 200);
            });

            // Debug console button handler
            if (debugConsoleBtn) {
                debugConsoleBtn.addEventListener('click', () => {
                    // Load current debug settings
                    const settings = getDebugSettings();
                    if (debugEnabledCheckbox) debugEnabledCheckbox.checked = !!window.debug_logging;
                    if (debugSettingsCheckbox) debugSettingsCheckbox.checked = !!settings.debugSettings;
                    if (debugLoadingCheckbox) debugLoadingCheckbox.checked = !!settings.debugLoading;
                    if (debugCachingCheckbox) debugCachingCheckbox.checked = !!settings.debugCaching;
                    if (debugNetworkCheckbox) debugNetworkCheckbox.checked = !!settings.debugNetwork;
                    if (debugErrorsCheckbox) debugErrorsCheckbox.checked = !!settings.debugErrors;
                    openDebugModal();
                });
            }

            if (debugCloseBtn) debugCloseBtn.addEventListener('click', closeDebugModal);

            if (debugSaveBtn) {
                debugSaveBtn.addEventListener('click', () => {
                    const settings = {
                        debugSettings: !!debugSettingsCheckbox?.checked,
                        debugLoading: !!debugLoadingCheckbox?.checked,
                        debugCaching: !!debugCachingCheckbox?.checked,
                        debugNetwork: !!debugNetworkCheckbox?.checked,
                        debugErrors: !!debugErrorsCheckbox?.checked
                    };
                    try {
                        const enabled = !!debugEnabledCheckbox?.checked;
                        saveDebugSettings(settings, enabled);
                        if (enabled) console.log('[LDT] Debug logging enabled. Selected categories:', settings);
                        closeDebugModal();
                    } catch (e) {
                        console.error('[LDT] Failed to save debug settings:', e);
                        alert('Failed to save debug settings. See the browser console for details.');
                    }
                });
            }

            if (clearCacheBtn) clearCacheBtn.addEventListener('click', () => {
                if (confirm('Clear all cached images? This cannot be undone.')) {
                    try {
                        const dbReq = indexedDB.deleteDatabase('LDT_ImageCache');
                        dbReq.onsuccess = () => {
                            alert('Image cache cleared successfully.');
                            if (window.ldtDebugLog) window.ldtDebugLog('caching', 'Image cache cleared.');
                        };
                        dbReq.onerror = () => {
                            alert('Error clearing cache.');
                            if (window.ldtDebugLog) window.ldtDebugLog('error', 'Error clearing cache: ' + dbReq.error);
                        };
                    } catch (e) {
                        alert('Error clearing cache: ' + e.message);
                        if (window.ldtDebugLog) window.ldtDebugLog('error', 'Cache clear error: ' + e.message);
                    }
                }
            });

        } catch (e) {
            if (window.ldtDebugLog) window.ldtDebugLog('error', 'LDT config UI insertion failed: ' + e.message);
        }
    })();