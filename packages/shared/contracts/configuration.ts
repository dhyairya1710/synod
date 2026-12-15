import type { Config, Configuration } from './runtime';

export function isConfig(value: unknown): value is Config {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.values(value).every((field) => typeof field === 'string')
  );
}

// Only the latest live load may authorize writes, including across StrictMode remounts.
export function configuration(read: () => Promise<Config>, write: Configuration['save']): Configuration {
  let generation = 0;
  let ready = false;
  return {
    load(loaded, failed) {
      const id = ++generation;
      ready = false;
      void Promise.resolve()
        .then(read)
        .then(
          (values) => {
            if (id !== generation) return;
            if (!isConfig(values)) return failed();
            ready = true;
            loaded(values);
          },
          () => {
            if (id === generation) failed();
          },
        );
      return () => {
        if (id === generation) {
          generation++;
          ready = false;
        }
      };
    },
    async save(values) {
      if (!ready) throw Error('Workspace defaults unavailable.');
      return write(values);
    },
  };
}
