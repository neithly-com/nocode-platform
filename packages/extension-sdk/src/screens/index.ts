/**
 * The screens of an extension, written in TypeScript and built into the JSON the tool reads
 * (`*.screen.json`, which stays accepted): `import { screen, grid, ... } from "@repo/extension-sdk/screens"`.
 */
export { boolean, both, data, integer, list, record, shape, string } from "./data";
export type { Shape } from "./data";
export {
  cards,
  choice,
  choiceGroup,
  multiselect,
  numberInput,
  select,
  selectFrom,
  textInput,
  toggle,
} from "./fields";
export type { ChoiceOption, Icon, SlotId, Tone } from "./fields";
export {
  badge,
  callout,
  columns,
  heading,
  iff,
  section,
  slot,
  stack,
  tab,
  tabs,
  text,
} from "./layout";
export { rowList, generated } from "./list";
export type { NewRow } from "./list";
export { button, dialog, drawer, menu } from "./overlay";
export type { MenuItem, Overlay } from "./overlay";
export { picker, simulate } from "./simulate";
export { tree } from "./tree";
export type { TreeOptions } from "./tree";
export { column, grid, heatmap } from "./grid";
export type { GridRows, HeatStep } from "./grid";
export { byColumn, byField, byId, byRow, every, project, rowOf } from "./refs";
export type { Column, Field, ListRef, Place as DataPlace, Row } from "./refs";
export { extend, screen, screenFiles } from "./screen";
export type { ScreenDefinition, ScreenJson, ScreenOptions, Where } from "./screen";
