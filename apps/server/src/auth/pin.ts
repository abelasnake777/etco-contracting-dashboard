import bcrypt from 'bcryptjs';

const COST = 10;
/** Compared against when the username doesn't exist, so timing doesn't reveal valid usernames. */
const DUMMY_HASH = bcrypt.hashSync('0000', COST);

export const hashPin = (pin: string) => bcrypt.hash(pin, COST);
export const verifyPin = (pin: string, hash: string | null | undefined) =>
  bcrypt
    .compare(pin, hash && hash.startsWith('$2') ? hash : DUMMY_HASH)
    .then((ok) => ok && !!hash?.startsWith('$2'));
