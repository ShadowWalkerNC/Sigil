'use strict';
// Legacy global registrar retired. Register only approved per-guild commands
// by explicitly setting SIGIL_REGISTER_GUILD_COMMANDS=1 and starting Sigil.
console.error('Global command registration is disabled. Use the documented, explicit guild registration flag.');
process.exitCode = 1;
