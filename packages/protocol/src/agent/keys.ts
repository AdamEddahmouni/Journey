import { z } from 'zod';

/**
 * A modifier chord using Journey's documented key names. `Win` is the Windows
 * key, `Meta` is the platform meta modifier (Command on macOS, Super on Linux)
 * and `Cmd` is macOS's name for it. An unknown key is a protocol error, not a
 * runtime surprise.
 */
const KEY_CHORD =
  /^((Ctrl|Alt|Shift|Win|Meta|Cmd)\+)*(F([1-9]|1[0-2])|Enter|Escape|Tab|Backspace|Delete|Space|Home|End|PageUp|PageDown|Arrow(Up|Down|Left|Right)|[A-Za-z0-9])$/;

/** A single key or modifier chord using the documented key names. */
export const keyChordSchema = z.string().min(2).max(40).regex(KEY_CHORD, 'Unsupported key chord');
