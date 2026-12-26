// The one file that reads `../index`: `Register` is declared there, since a module can only be added to
// where it declares, not where it exports again.
import type { Emit } from "../event/emit";
import type { Register } from "../index";
import type { SettingDefinition, Settings, SettingsOf } from "../settings/setting";
import type { ExtensionContext } from "./context";

/** The settings of the extension `R` says; of any name and type where it says none, in a project. */
export type SettingsFrom<R> = R extends {
  extension: { settings?: infer D extends Record<string, SettingDefinition> };
}
  ? SettingsOf<D>
  : // oxlint-disable-next-line typescript/no-explicit-any -- checked where it was written, see Register
    Record<string, any>;

/** The database lent to the extension: typed by `./table`, which an extension with tables imports. */
export type DatabaseFrom<R> = R extends { database: infer D } ? D : unknown;

/** What every handler of the new writing is given, whatever it handles. */
export type HandlerContext = {
  /** The values of the settings of the extension, those kept in a variable included. */
  settings: SettingsFrom<Register>;
  /** The database of the application. */
  db: DatabaseFrom<Register>;
  /** Sends an event of the extension: `await emit(paymentReceived, { orderId, amount })`. */
  emit: Emit;
};

/**
 * The settings, the database and the `emit` of a call, typed as the author's folder says: the settings come
 * from the list the tool writes, the database from the application, which lends it as `db`.
 */
export function givenBy(context: ExtensionContext): HandlerContext;
export function givenBy({ settings, services, emit }: ExtensionContext): {
  settings: Settings;
  db: unknown;
  emit: Emit;
} {
  return { settings, db: services["db"], emit };
}
