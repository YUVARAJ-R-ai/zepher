/** Its message is always our own text, so it is safe to show. */
export class PromptError extends Error {
  name = 'PromptError';
}

/** Asks for a password without showing it. Fails when nobody is at the keyboard, instead of guessing. */
export async function hiddenPrompt(message: string, confirm: boolean, otherwise: string): Promise<string> {
  if (!process.stdin.isTTY) throw new PromptError(`A password is needed, but nobody can type it here. Run this in a terminal, or ${otherwise}.`);
  const { password } = await import('@inquirer/prompts');
  // Prompts go to stderr so stdout stays clean for --json.
  const context = { output: process.stderr };
  const value = await password({ message, mask: false }, context);
  if (confirm && value !== await password({ message: 'Type it again:', mask: false }, context)) {
    throw new PromptError('The two did not match. Nothing was changed.');
  }
  return value;
}
