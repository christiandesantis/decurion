/** Give up after a while. What comes later is thrown away by `late`. */
export async function within<T>(
  ms: number,
  what: Promise<T>,
  why: string,
  late: (value: T) => void = () => {},
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let isLate = false;
  what.then(
    (value) => {
      if (isLate) late(value);
    },
    () => {},
  );
  try {
    return await Promise.race([
      what,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          isLate = true;
          reject(new Error(why));
        }, ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
