import { files } from "@neithly-com/sdk";

const kept = new Map<string, Uint8Array>();

export default files.answer({
  save: ({ path, content }) => void kept.set(path, content),
  read: ({ path }) => kept.get(path) ?? null,
  link: ({ path, seconds }) => `https://files.example.com/${path}?seconds=${seconds}`,
  remove: ({ path }) => kept.delete(path),
});
