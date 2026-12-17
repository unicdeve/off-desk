/** Whether the Mac's screen is locked, or null if we couldn't tell. */
export async function isScreenLocked(): Promise<boolean | null> {
  try {
    const proc = Bun.spawn(["/usr/sbin/ioreg", "-n", "Root", "-d1", "-a"], { stdout: "pipe", stderr: "ignore" });
    const out = await new Response(proc.stdout).text();
    if ((await proc.exited) !== 0) return null;
    const match = out.match(/<key>IOConsoleLocked<\/key>\s*<(true|false)\/>/);
    return match ? match[1] === "true" : null;
  } catch {
    return null;
  }
}
