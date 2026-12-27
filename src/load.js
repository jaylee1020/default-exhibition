const failures = new Map(); // url -> how often it failed to load

/**
 * `import()` that can work on a later try. A browser may remember that a module, or one it imports,
 * failed to load, and then every import of the same URL fails until the page is reloaded. So after
 * a failure the next try uses a new URL. `load` must resolve URLs from src/, as import() here does.
 */
export async function importRetrying(url, load = (path) => import(path)) {
  const failed = failures.get(url) ?? 0;
  try {
    return await load(failed ? `${url}?retry=${failed}` : url);
  } catch (error) {
    failures.set(url, failed + 1);
    throw error;
  }
}
