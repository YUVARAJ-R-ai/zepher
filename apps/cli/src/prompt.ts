/** Asks for a password without showing it. Fails when nobody is at the keyboard, instead of guessing. */
export async function hiddenPrompt(message: string, confirm: boolean, otherwise: string): Promise<string> {
  if (!process.stdin.isTTY) throw new Error(`A password is needed, but nobody can type it here. Run this in a terminal, or ${otherwise}.`);
  const { password } = await import('@inquirer/prompts');
  // Prompts go to stderr so stdout stays clean for --json.
  const context = { output: process.stderr };
  const value = await password({ message, mask: true }, context);
  if (confirm && value !== await password({ message: 'Type it again:', mask: true }, context)) {
    throw new Error('The two did not match. Nothing was changed.');
  }
  return value;
}
