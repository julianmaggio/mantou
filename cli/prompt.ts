import * as clack from "@clack/prompts";
import { ui } from "./ui.ts";

export class UserCancelledError extends Error {
  constructor() {
    super("Operation cancelled.");
    this.name = "UserCancelledError";
  }
}

export function isInteractive(): boolean {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}

export function isRichOutput(): boolean {
  return Boolean(process.stdout.isTTY);
}

function unwrapOrCancel<T>(value: T | symbol): Exclude<T, symbol> {
  if (clack.isCancel(value)) {
    clack.cancel("Operation cancelled.");
    throw new UserCancelledError();
  }
  return value as Exclude<T, symbol>;
}

export function promptIntro(title: string, subtitle?: string): void {
  if (!isRichOutput()) return;
  const header = subtitle
    ? `${ui.badge(title)} ${ui.dim(subtitle)}`
    : ui.badge(title);
  clack.intro(header);
}

export function promptOutro(message: string): void {
  if (isRichOutput()) {
    clack.outro(message);
    return;
  }
  console.log(message);
}

export function promptCancel(message = "Operation cancelled."): void {
  if (isRichOutput()) {
    clack.cancel(message);
    return;
  }
  console.log(message);
}

export function promptNote(message: string, title?: string): void {
  if (isRichOutput()) {
    clack.note(message, title);
    return;
  }
  if (title) console.log(`\n${title}:`);
  console.log(message);
}

export function createSpinner() {
  if (!isRichOutput()) {
    return {
      start(message: string) {
        console.log(message);
      },
      message(message: string) {
        console.log(message);
      },
      stop(message: string) {
        console.log(message);
      },
      error(message: string) {
        console.error(message);
      },
    };
  }

  const s = clack.spinner();
  return {
    start(message: string) {
      s.start(message);
    },
    message(message: string) {
      s.message(message);
    },
    stop(message: string) {
      s.stop(message);
    },
    error(message: string) {
      s.error(message);
    },
  };
}

export async function askText(
  message: string,
  defaultValue: string,
  options: {
    placeholder?: string;
    validate?: (value: string | undefined) => string | Error | undefined;
  } = {},
): Promise<string> {
  if (!isInteractive()) return defaultValue;
  const result = unwrapOrCancel(
    await clack.text({
      message,
      defaultValue,
      placeholder: options.placeholder ?? defaultValue,
      validate: options.validate,
    }),
  );
  const trimmed = result.trim();
  return trimmed.length > 0 ? trimmed : defaultValue;
}

export async function askConfirm(
  message: string,
  defaultValue: boolean,
): Promise<boolean> {
  if (!isInteractive()) return defaultValue;
  return unwrapOrCancel(
    await clack.confirm({
      message,
      initialValue: defaultValue,
    }),
  );
}

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

export async function askSelect<T extends string>(
  message: string,
  options: readonly SelectOption<T>[],
  defaultValue: T,
): Promise<T> {
  if (!isInteractive()) return defaultValue;
  const selected = unwrapOrCancel(
    await clack.select<string>({
      message,
      initialValue: defaultValue,
      options: options.map((opt) => ({
        value: opt.value,
        label: opt.label,
        ...(opt.hint ? { hint: opt.hint } : {}),
      })),
    }),
  );
  return selected as T;
}
