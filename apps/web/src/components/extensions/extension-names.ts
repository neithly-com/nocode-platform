import { useListExtensions } from "#src/api/generated/api";

/** The name of an imported extension, as the person knows it, by its folder; its key until read. */
export function useExtensionName(enabled = true) {
  const imported = useListExtensions({ query: { enabled } });
  return (key: string) => imported.data?.extensions.find((each) => each.id === key)?.name ?? key;
}

const TARGET_NAMES: Record<string, string> = {
  nestjs: "NestJS",
  django: "Django",
  fastapi: "FastAPI",
};

/** The kinds of application an extension is made for, as their names are written: « NestJS », not `nestjs`. */
export const targetsText = (targets: readonly string[]) =>
  targets
    .map((kind) => TARGET_NAMES[kind] ?? kind.charAt(0).toUpperCase() + kind.slice(1))
    .join(", ");
