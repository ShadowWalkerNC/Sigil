'use strict';
// Historical GUI, webhooks and automatic moderation are not started.
require('./src/index').main().catch(() => {
    console.error('[Sigil] Startup failed; check approved guild policy and credentials.');
    process.exit(1);
});
