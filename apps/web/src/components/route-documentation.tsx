import { Toolbar } from "@base-ui/react/toolbar";
import type { CodeFlow } from "@repo/element-index";
import { ExternalLink, Link2, Plus, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { CodeTokens } from "#src/components/code-text";
import { FormError } from "#src/components/form";
import { Markdown } from "#src/components/markdown";
import {
  FormatButton,
  MarkButtons,
  useMarkdownMarks,
  WEB,
} from "#src/components/organigram/documentation-bar";
import type { RouteEdit } from "#src/components/route-dialogs";
import { IconButton } from "#src/components/ui/icon-button";
import { Input } from "#src/components/ui/input";
import { Select } from "#src/components/ui/select";
import { WritersOnly } from "#src/components/writers-only";

const statusColor = (status: number) =>
  status < 300 ? "text-green-600 dark:text-green-400" : "text-amber-600 dark:text-amber-400";

/** A description written in a cell: saved when the field is left, if it changed. */
function DescriptionCell({
  value,
  label,
  onSave,
}: {
  value: string;
  label: string;
  onSave: (description: string) => void;
}) {
  const [text, setText] = useState(value);
  return (
    <Input
      aria-label={label}
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => text !== value && onSave(text)}
      className="h-7 min-w-40"
    />
  );
}

/** The description in Markdown, typed under the bar of the documentation of a workflow. */
function DescriptionSource({
  value,
  readOnly,
  onChange,
  onLeave,
}: {
  value: string;
  readOnly: boolean;
  onChange: (text: string) => void;
  onLeave: () => void;
}) {
  const { t } = useTranslation(["editor", "parts"]);
  const id = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const marks = useMarkdownMarks(area, readOnly, onChange);
  /** A link to the web: an element of the project means nothing in Swagger. */
  const link = () => {
    const field = area.current;
    if (!field) return;
    const text =
      field.value.slice(field.selectionStart, field.selectionEnd) || t("parts:links.text");
    const address = text.length + 3;
    marks.insert(`[${text}](${WEB})`, [address, address + WEB.length]);
  };
  return (
    <div className="overflow-hidden rounded-md border has-[textarea:focus-visible]:border-ring has-[textarea:focus-visible]:ring-2 has-[textarea:focus-visible]:ring-ring/50">
      <WritersOnly>
        {/* A press in the bar leaves the focus in the source, which is saved once it is left. */}
        <Toolbar.Root
          aria-label={t("parts:documentation.formatting")}
          aria-controls={id}
          disabled={readOnly}
          className="flex flex-wrap items-center gap-0.5 border-b px-2 py-1"
          onMouseDown={(event) => event.preventDefault()}
        >
          <MarkButtons
            {...marks}
            link={
              <FormatButton label={t("parts:links.link")} onClick={link}>
                <Link2 aria-hidden />
              </FormatButton>
            }
          />
          <span className="ml-auto px-2 text-xs text-muted-foreground">Markdown</span>
        </Toolbar.Root>
      </WritersOnly>
      <span
        aria-hidden
        className="block px-3 pt-2 text-[0.7rem] font-medium tracking-wider text-muted-foreground uppercase"
      >
        {t("parts:documentation.source")}
      </span>
      <textarea
        ref={area}
        id={id}
        aria-label={t("flows.doc.description")}
        value={value}
        readOnly={readOnly}
        rows={5}
        spellCheck
        placeholder={t("flows.doc.descriptionPlaceholder")}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onLeave}
        className="block w-full resize-y bg-transparent px-3 py-2 font-mono text-sm leading-relaxed outline-none placeholder:text-muted-foreground"
      />
    </div>
  );
}

/**
 * What a route says of itself for its OpenAPI document (Swagger): the summary, the description,
 * the inputs and the responses written in the decorators of its method, and an example of one.
 * What is written as code (a schema, a type) is read and left as it is. Beside it, what Swagger
 * shows of the route as it is written now.
 */
export function RouteDocumentation({
  doc,
  route,
  method,
  path,
  swaggerUrl,
  onEdit,
}: {
  doc: CodeFlow["doc"];
  /** The route, `GET /clients`: what an edit names. */
  route: string;
  method?: string | undefined;
  path?: string | undefined;
  /** The Swagger page of the application, when there is one to open. */
  swaggerUrl?: string | undefined;
  /** Writes in the controller; none where the file cannot be written. */
  onEdit?: RouteEdit | undefined;
}) {
  const { t } = useTranslation("editor");
  const ids = { input: useId(), status: useId() };
  const [summary, setSummary] = useState(doc?.summary ?? "");
  const [description, setDescription] = useState(doc?.description ?? "");
  const [refused, setRefused] = useState<string>();
  const [input, setInput] = useState({ name: "", in: "query" as "query" | "path" });
  const [status, setStatus] = useState({ code: "", description: "" });
  const send = async (edit: Parameters<RouteEdit>[0]) => {
    if (!onEdit) return false;
    const why = await onEdit(edit);
    setRefused(why);
    return why === undefined;
  };
  const save = async (next: { summary: string; description: string }) => {
    if (next.summary === (doc?.summary ?? "") && next.description === (doc?.description ?? "")) {
      return;
    }
    await send({
      kind: "route-doc",
      route,
      summary: next.summary,
      description: next.description,
    });
  };
  if (!doc && !onEdit) {
    return <p className="max-w-prose p-4 text-sm text-muted-foreground">{t("flows.doc.none")}</p>;
  }
  const examples = (doc?.responses ?? []).filter((response) => response.example !== undefined);
  return (
    // By the room of the pane, not of the window: the explorer and the routes take most of it.
    <div className="@container h-full min-h-0 overflow-auto">
      <div className="grid gap-6 p-4 @2xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <section className="flex flex-col gap-1.5">
            <h3 className="text-sm font-medium">{t("flows.doc.summary")}</h3>
            <Input
              value={summary}
              readOnly={!onEdit}
              placeholder={t("flows.doc.summaryPlaceholder")}
              onChange={(event) => setSummary(event.target.value)}
              onBlur={() => void save({ summary, description })}
            />
          </section>
          <section className="flex flex-col gap-1.5">
            <h3 className="text-sm font-medium">
              {t("flows.doc.description")}{" "}
              <span className="font-normal text-muted-foreground">· {t("flows.doc.markdown")}</span>
            </h3>
            <DescriptionSource
              value={description}
              readOnly={!onEdit}
              onChange={setDescription}
              onLeave={() => void save({ summary, description })}
            />
          </section>
          {refused !== undefined && (
            <FormError message={t("flows.doc.notSaved", { reason: refused })} />
          )}
          {((doc && doc.inputs.length > 0) || onEdit) && (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-sm font-medium">{t("flows.doc.inputs")}</h3>
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-muted-foreground">
                  <tr>
                    <th className="py-1 pr-3 font-normal">{t("flows.doc.name")}</th>
                    <th className="py-1 pr-3 font-normal">{t("flows.doc.where")}</th>
                    <th className="py-1 font-normal">{t("flows.doc.descriptionColumn")}</th>
                    <th className="w-8" />
                  </tr>
                </thead>
                <tbody>
                  {(doc?.inputs ?? []).map((each) => (
                    <tr key={`${each.in}:${each.name}`} className="border-t align-middle">
                      <td className="py-1.5 pr-3 font-mono">{each.name}</td>
                      <td className="py-1.5 pr-3 text-muted-foreground">
                        {t(`flows.doc.${each.in}`)}
                        {each.required === true && ` · ${t("flows.doc.required")}`}
                      </td>
                      <td className="py-1.5 pr-2">
                        {onEdit ? (
                          <DescriptionCell
                            label={t("flows.doc.inputDescription", { name: each.name })}
                            value={each.description ?? ""}
                            onSave={(next) =>
                              void send({
                                kind: "route-doc-item",
                                route,
                                input: { name: each.name, in: each.in },
                                description: next,
                              })
                            }
                          />
                        ) : (
                          each.description
                        )}
                      </td>
                      <td>
                        {onEdit && (
                          <IconButton
                            label={t("flows.doc.removeInput", { name: each.name })}
                            onClick={() =>
                              void send({
                                kind: "route-doc-item",
                                route,
                                input: { name: each.name, in: each.in },
                                remove: true,
                              })
                            }
                          >
                            <Trash2 aria-hidden className="size-3.5" />
                          </IconButton>
                        )}
                      </td>
                    </tr>
                  ))}
                  {onEdit && (
                    <tr className="border-t align-middle">
                      <td className="py-1.5 pr-3">
                        <Input
                          id={ids.input}
                          aria-label={t("flows.doc.newInput")}
                          placeholder={t("flows.doc.newInput")}
                          value={input.name}
                          onChange={(event) => setInput({ ...input, name: event.target.value })}
                          className="h-7 font-mono"
                        />
                      </td>
                      <td className="py-1.5 pr-3">
                        <Select
                          aria-label={t("flows.doc.where")}
                          className="w-28"
                          value={input.in}
                          onChange={(event) =>
                            setInput({ ...input, in: event.target.value as "query" | "path" })
                          }
                        >
                          <option value="query">{t("flows.doc.query")}</option>
                          <option value="path">{t("flows.doc.path")}</option>
                        </Select>
                      </td>
                      <td />
                      <td>
                        <IconButton
                          label={t("flows.doc.addInput")}
                          disabled={input.name.trim() === ""}
                          onClick={() =>
                            void send({
                              kind: "route-doc-item",
                              route,
                              input: { name: input.name.trim(), in: input.in },
                              description: "",
                            }).then((done) => done && setInput({ name: "", in: input.in }))
                          }
                        >
                          <Plus aria-hidden className="size-4" />
                        </IconButton>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </section>
          )}
          {((doc && doc.responses.length > 0) || onEdit) && (
            <section className="flex flex-col gap-1.5">
              <h3 className="text-sm font-medium">{t("flows.doc.responses")}</h3>
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-muted-foreground">
                  <tr>
                    <th className="w-20 py-1 pr-3 font-normal">{t("flows.doc.status")}</th>
                    <th className="py-1 font-normal">{t("flows.doc.descriptionColumn")}</th>
                    <th className="w-8" />
                  </tr>
                </thead>
                <tbody>
                  {(doc?.responses ?? []).map((response) => (
                    <tr key={response.status} className="border-t align-middle">
                      <td className={`py-1.5 pr-3 font-mono ${statusColor(response.status)}`}>
                        {response.status}
                      </td>
                      <td className="py-1.5 pr-2">
                        {onEdit ? (
                          <DescriptionCell
                            label={t("flows.doc.responseDescription", { status: response.status })}
                            value={response.description ?? ""}
                            onSave={(next) =>
                              void send({
                                kind: "route-doc-item",
                                route,
                                response: response.status,
                                description: next,
                              })
                            }
                          />
                        ) : (
                          response.description
                        )}
                      </td>
                      <td>
                        {onEdit && (
                          <IconButton
                            label={t("flows.doc.removeResponse", { status: response.status })}
                            onClick={() =>
                              void send({
                                kind: "route-doc-item",
                                route,
                                response: response.status,
                                remove: true,
                              })
                            }
                          >
                            <Trash2 aria-hidden className="size-3.5" />
                          </IconButton>
                        )}
                      </td>
                    </tr>
                  ))}
                  {onEdit && (
                    <tr className="border-t align-middle">
                      <td className="py-1.5 pr-3">
                        <Input
                          id={ids.status}
                          aria-label={t("flows.doc.newStatus")}
                          placeholder="404"
                          inputMode="numeric"
                          value={status.code}
                          onChange={(event) => setStatus({ ...status, code: event.target.value })}
                          className="h-7 font-mono"
                        />
                      </td>
                      <td className="py-1.5 pr-2">
                        <Input
                          aria-label={t("flows.doc.newResponse")}
                          placeholder={t("flows.doc.newResponse")}
                          value={status.description}
                          onChange={(event) =>
                            setStatus({ ...status, description: event.target.value })
                          }
                          className="h-7"
                        />
                      </td>
                      <td>
                        <IconButton
                          label={t("flows.doc.addResponse")}
                          disabled={!/^[1-5]\d\d$/.test(status.code.trim())}
                          onClick={() =>
                            void send({
                              kind: "route-doc-item",
                              route,
                              response: Number(status.code.trim()),
                              description: status.description,
                            }).then((done) => done && setStatus({ code: "", description: "" }))
                          }
                        >
                          <Plus aria-hidden className="size-4" />
                        </IconButton>
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </section>
          )}
          {examples.map((response) => (
            <section key={response.status} className="flex flex-col gap-1.5">
              <h3 className="text-sm font-medium">
                {t("flows.doc.example", { status: response.status })}{" "}
                <span className="font-normal text-muted-foreground">· {t("flows.doc.json")}</span>
              </h3>
              <pre
                className="overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs"
                data-scroll=""
              >
                <CodeTokens code={JSON.stringify(response.example, null, 2)} language="json" />
              </pre>
            </section>
          ))}
        </div>
        <aside aria-label={t("flows.doc.preview")} className="flex min-w-0 flex-col gap-2">
          <h3 className="text-sm font-medium">{t("flows.doc.preview")}</h3>
          <div className="overflow-hidden rounded-md border text-xs">
            <div className="flex items-center gap-2 border-b bg-muted/40 px-3 py-2">
              {method && <span className="font-mono font-semibold">{method}</span>}
              <span className="min-w-0 flex-1 truncate font-mono">{path}</span>
              <span className="truncate text-muted-foreground">{summary}</span>
            </div>
            <div className="flex flex-col gap-2 p-3">
              {description.trim() !== "" && <Markdown source={description} level={4} />}
              {doc && doc.inputs.length > 0 && (
                <>
                  <h4 className="font-semibold">{t("flows.doc.previewParameters")}</h4>
                  {doc.inputs.map((each) => (
                    <p key={`${each.in}:${each.name}`} className="flex gap-3">
                      <span className="w-14 shrink-0 font-mono">{each.name}</span>
                      <span className="text-muted-foreground">
                        ({each.in}){each.description ? ` · ${each.description}` : ""}
                      </span>
                    </p>
                  ))}
                </>
              )}
              {doc && doc.responses.length > 0 && (
                <>
                  <h4 className="font-semibold">{t("flows.doc.responses")}</h4>
                  {doc.responses.map((response) => (
                    <p key={response.status} className="flex gap-3">
                      <span className="w-14 shrink-0 font-mono">{response.status}</span>
                      <span className="text-muted-foreground">{response.description}</span>
                    </p>
                  ))}
                </>
              )}
            </div>
          </div>
          {swaggerUrl !== undefined && (
            <a
              href={swaggerUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 self-start text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              {t("flows.doc.openSwagger")} <ExternalLink aria-hidden className="size-3.5" />
            </a>
          )}
        </aside>
      </div>
    </div>
  );
}
