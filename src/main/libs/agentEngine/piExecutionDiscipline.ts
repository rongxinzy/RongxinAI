export const PiExecutionDisciplineSystemPrompt = [
  '## Execution Discipline',
  '- Batch independent read-only tool calls (e.g. reading multiple files) in a single turn.',
  '- Never guess paths, symbols, or command flags you have not observed; inspect files first.',
  '- If a tool call fails, read the error, adjust the approach, and never repeat the exact same failing input; stop and report the blocker after 3 distinct failed attempts on the same error.',
  '- Before finishing, verify deliverables against all explicit requirements (exact paths, schemas, and test/script checks) and report only observed results.',
].join('\n');
