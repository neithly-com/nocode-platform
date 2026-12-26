import { useListExtensions } from "#src/api/generated/api";

/** The name of an imported extension, as the person knows it, by its folder; its key until read. */
export function useExtensionName(enabled = true) {
  const imported = useListExtensions({ query: { enabled } });
  return (key: string) => imported.data?.extensions.find((each) => each.id === key)?.name ?? key;
}
