/** Electron-free SQLite boundary for companion schema, startup recovery, and session isolation. */
export { initializeCompanionSchema } from './schema';
export { interruptPendingCompanionReplies as recoverInterruptedCompanionWork } from './chatPersistence';
export { companionSessionScopeFilter, resolveCompanionTaskOwner } from './taskOwnership';
