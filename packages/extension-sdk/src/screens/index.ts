/**
 * The screens of an extension, written in TypeScript and built into the JSON the tool reads
 * (`*.screen.json`, which stays accepted): `import { screen, grid, ... } from "@repo/extension-sdk/screens"`.
 */
export { boolean, data, integer, list, record, shape, string } from "./data";
export type { Shape } from "./data";
export { choice, numberInput, select, textInput, toggle } from "./fields";
export type { ChoiceOption, Icon, SlotId, Tone } from "./fields";
export { badge, callout, columns, heading, section, slot, tab, tabs, text } from "./layout";
export { column, grid, heatmap } from "./grid";
export type { GridRows, HeatStep } from "./grid";
export { byColumn, byRow, project } from "./refs";
export type { Column, ListRef, Place as DataPlace, Row } from "./refs";
export { extend, screen, screenFiles } from "./screen";
export type { ScreenDefinition, ScreenJson, ScreenOptions, Where } from "./screen";
