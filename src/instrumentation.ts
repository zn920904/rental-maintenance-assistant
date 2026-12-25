export async function register() {
  // Next.js removes this block from the Edge build, where process.exit does not exist.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { env } = await import("@/config/env");
    try {
      env();
    } catch (err) {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1); // do not stay up with a broken configuration
    }
  }
}
