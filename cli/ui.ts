import * as clack from "@clack/prompts";

const colorEnabled =
  !process.env.NO_COLOR &&
  process.env.FORCE_COLOR !== "0" &&
  Boolean(process.stdout.isTTY);

function wrap(code: string, text: string): string {
  return colorEnabled ? `\x1b[${code}m${text}\x1b[0m` : text;
}

export const ui = {
  bold: (s: string) => wrap("1", s),
  dim: (s: string) => wrap("2", s),
  black: (s: string) => wrap("30", s),
  red: (s: string) => wrap("31", s),
  green: (s: string) => wrap("32", s),
  yellow: (s: string) => wrap("33", s),
  blue: (s: string) => wrap("34", s),
  magenta: (s: string) => wrap("35", s),
  cyan: (s: string) => wrap("36", s),
  bgCyan: (s: string) => wrap("46", s),
  badge: (label: string) =>
    colorEnabled ? `\x1b[46m\x1b[30m\x1b[1m ${label} \x1b[0m` : `[${label}]`,
};

function isTty(): boolean {
  return Boolean(process.stdout.isTTY);
}

export function logInfo(message: string): void {
  if (isTty()) {
    clack.log.info(message);
    return;
  }
  console.log(`${ui.cyan("info")}  ${message}`);
}

export function logStep(message: string): void {
  if (isTty()) {
    clack.log.step(message);
    return;
  }
  console.log(`${ui.cyan("step")}  ${message}`);
}

export function logSuccess(message: string): void {
  if (isTty()) {
    clack.log.success(message);
    return;
  }
  console.log(`${ui.green("done")}  ${message}`);
}

export function logWarn(message: string): void {
  if (isTty()) {
    clack.log.warn(message);
    return;
  }
  console.warn(`${ui.yellow("warn")}  ${message}`);
}

export function logError(message: string): void {
  if (isTty()) {
    clack.log.error(message);
    return;
  }
  console.error(`${ui.red("error")} ${message}`);
}

export function logMessage(message: string): void {
  if (isTty()) {
    clack.log.message(message);
    return;
  }
  console.log(message);
}
