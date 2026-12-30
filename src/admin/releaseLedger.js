'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

// Each exclusive claim is recorded before the Discord send. If delivery
// becomes uncertain, do not automatically clear it; a human checks Discord.
// A persistent, private existing volume is required for release automation.
function createReleaseLedger(directory) {
    if (!directory) return () => false;
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    return (guild, project, version) => {
        const key = createHash('sha256').update(JSON.stringify([guild, project, version])).digest('hex');
        const file = path.join(directory, key + '.claim');
        try {
            fs.closeSync(fs.openSync(file, 'wx', 0o600));
            return true;
        } catch (error) {
            if (error.code === 'EEXIST') return false;
            throw error;
        }
    };
}
module.exports = { createReleaseLedger };
