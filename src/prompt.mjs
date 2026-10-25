import { createInterface } from "node:readline/promises";

const CTRL_C = String.fromCharCode(3);
const BACKSPACE = [String.fromCharCode(8), String.fromCharCode(127)];
const ESCAPE_SEQUENCE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[~A-Za-z]`, "g");

export const interactive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY);

/** One answer typed at the terminal. */
export async function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}

/** A secret typed or pasted at the terminal, never echoed. */
export function askSecret(question) {
  const { stdin, stdout } = process;
  stdout.write(question);
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = (error) => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write("\n");
      if (error) reject(error);
      else resolve(value.replace(ESCAPE_SEQUENCE, "").trim());
    };
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") return finish();
        if (char === CTRL_C) return finish(new Error("Cancelled."));
        value = BACKSPACE.includes(char) ? value.slice(0, -1) : value + char;
      }
    };
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.on("data", onData);
    stdin.resume();
  });
}

/** The first line piped into the command, for a key passed without a terminal. */
export async function firstLine() {
  let text = "";
  for await (const chunk of process.stdin) {
    text += chunk;
    if (text.includes("\n")) break;
  }
  return text.split("\n")[0].trim();
}
