import {
  Children,
  useState,
  type ComponentProps,
  isValidElement,
  type ReactElement,
  type ReactNode,
  useSyncExternalStore,
} from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeHighlight from "rehype-highlight";
import rehypeRaw from "rehype-raw";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";

import { inlineCode } from "#src/components/ui/inline-code";
import { sentenceLink } from "#src/components/ui/text-link";
import { cn } from "#src/lib/utils";

// The readme of a package or of an extension: text that its author wrote, shown as npm and GitHub
// show it (HTML blocks, badges, centred logos, tables, task lists, links by reference, coloured
// code). The HTML goes through the sanitizer with the schema of GitHub (`defaultSchema`): no script,
// style, iframe, form or event handler, and an `id` or `name` only with a prefix, so that none takes one of the page's.
// The documentation a project writes keeps `#src/components/markdown`, which never draws HTML.

/** The GitHub schema, with the few attributes a readme centres and sizes its logos with. */
const SCHEMA = {
  ...defaultSchema,
  tagNames: [...(defaultSchema.tagNames ?? []), "picture", "source"],
  attributes: {
    ...defaultSchema.attributes,
    source: ["srcSet", "media", "type"],
    img: [...(defaultSchema.attributes?.img ?? []), "width", "height", "align"],
    p: [...(defaultSchema.attributes?.p ?? []), "align"],
    div: [...(defaultSchema.attributes?.div ?? []), "align"],
    h1: [...(defaultSchema.attributes?.h1 ?? []), "align"],
    h2: [...(defaultSchema.attributes?.h2 ?? []), "align"],
    h3: [...(defaultSchema.attributes?.h3 ?? []), "align"],
    // Code blocks keep the language class the highlighter reads.
    code: [["className", /^language-[\w+-]+$/]],
  },
  // Anchors of the readme are not followed: its `id`s would take those of the page.
  clobberPrefix: "readme-",
};

/** Where a readme lives, to resolve what it writes as a relative path. */
export type ReadmeRepository = { owner: string; name: string; directory?: string } | undefined;

/** The owner and name of a GitHub repository, from the `repository` field of a package. */
export function githubRepository(url: string | null | undefined): ReadmeRepository {
  if (!url) return undefined;
  const found =
    /^(?:git\+)?(?:https?:\/\/(?:www\.)?github\.com\/|git@github\.com:|git:\/\/github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/#?].*)?$/.exec(
      url,
    );
  return found ? { owner: found[1]!, name: found[2]! } : undefined;
}

/**
 * What a link or an image of the readme leads to: an absolute http(s) or mailto address as it is, a
 * path relative to the repository on GitHub (`raw` for what is drawn, `blob` for a page), nothing
 * else (`javascript:`, `data:`, an anchor, a path with no repository to say where it is).
 */
export function resolved(url: string, kind: "raw" | "blob", repository: ReadmeRepository) {
  const trimmed = url.trim();
  if (/^(https?:|mailto:)/i.test(trimmed)) return trimmed;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed) || trimmed.startsWith("//") || trimmed.startsWith("#")) {
    return undefined;
  }
  if (!repository) return undefined;
  const path = trimmed.replace(/^\.?\//, "");
  const base = [repository.directory, path].filter(Boolean).join("/");
  return kind === "raw"
    ? `https://raw.githubusercontent.com/${repository.owner}/${repository.name}/HEAD/${base}`
    : `https://github.com/${repository.owner}/${repository.name}/blob/HEAD/${base}`;
}

/** Whether the tool is in its dark theme, as `applyPreferences` sets it on the page. */
function useDark() {
  return useSyncExternalStore(
    (notify) => {
      const observer = new MutationObserver(notify);
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
      return () => observer.disconnect();
    },
    () => document.documentElement.classList.contains("dark"),
    () => true,
  );
}

type SourceProps = { media?: string; srcSet?: string };
type ImageProps = { src?: string };

/**
 * `<picture>` as the tool's theme asks, not the system's: the source made for the dark scheme in
 * dark, for the light one in light, and the plain `<img>` when none is.
 */
function Picture({ children }: { children?: ReactNode }) {
  const dark = useDark();
  const wanted = dark ? "dark" : "light";
  const items = Children.toArray(children).filter(isValidElement) as ReactElement<
    SourceProps & ImageProps
  >[];
  const source = items.find(
    (item) =>
      item.props.srcSet !== undefined &&
      item.props.media?.replace(/\s/g, "").includes(`prefers-color-scheme:${wanted}`),
  );
  const image = items.find((item) => item.type !== "source" && item.props.src !== undefined);
  if (!image) return null;
  return source?.props.srcSet
    ? ({
        ...image,
        props: { ...image.props, src: source.props.srcSet.split(/[\s,]+/)[0] },
      } as ReactElement)
    : image;
}

/**
 * An image of the readme: only over https, loaded without a `Referer`. Until it is there it holds no
 * room (out of the flow and invisible), and one that does not load is its alternative text, so a
 * badge that fails leaves no gap. The size the readme asks for (a logo of 60 px) is on the image from
 * the start: it used to be set on load, and the browser drew the image at its natural size, over the
 * whole page, for the frame between its arrival and that update (a banner of a page opened for the
 * first time).
 */
function ReadmeImage({
  src,
  alt,
  width,
  height,
}: {
  src: string | undefined;
  alt: string;
  width?: string | number;
  height?: string | number;
}) {
  const [state, setState] = useState<"loading" | "loaded" | "failed">("loading");
  if (src === undefined || !src.startsWith("https://") || state === "failed") {
    return alt === "" ? null : <span className="text-muted-foreground">{alt}</span>;
  }
  return (
    <img
      src={src}
      alt={alt}
      width={width}
      height={height}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onLoad={() => setState("loaded")}
      onError={() => setState("failed")}
      className={cn(
        "inline-block max-w-full align-middle",
        state === "loading" && "pointer-events-none absolute opacity-0",
      )}
    />
  );
}

/** The elements of the readme, drawn by the tool's own styles. */
function componentsOf(repository: ReadmeRepository): Components {
  return {
    a: ({ href, children }) => {
      const target = href === undefined ? undefined : resolved(href, "blob", repository);
      return target === undefined ? (
        <span>{children}</span>
      ) : (
        <a
          href={target}
          target="_blank"
          rel="noreferrer noopener nofollow"
          className={sentenceLink}
        >
          {children}
        </a>
      );
    },
    // An image of another site: loaded without a `Referer`, only over https, and told apart from the
    // page it comes from. It still shows the address of the reader to its host (ADR 0089).
    img: ({ src, alt, width, height }) => (
      <ReadmeImage
        src={typeof src === "string" ? resolved(src, "raw", repository) : undefined}
        alt={alt ?? ""}
        width={width}
        height={height}
      />
    ),
    picture: Picture,
    source: () => null,
    h1: ({ children }) => <h3 className="mt-2 text-lg font-semibold">{children}</h3>,
    h2: ({ children }) => <h4 className="mt-2 text-base font-semibold">{children}</h4>,
    h3: ({ children }) => <h5 className="mt-1 text-sm font-semibold">{children}</h5>,
    h4: ({ children }) => <h6 className="text-sm font-semibold">{children}</h6>,
    h5: ({ children }) => <h6 className="text-sm font-semibold">{children}</h6>,
    h6: ({ children }) => <h6 className="text-sm font-semibold">{children}</h6>,
    ul: ({ children, className }) => (
      <ul
        className={cn(
          "list-disc space-y-1 pl-5",
          className?.includes("contains-task-list") && "list-none pl-1",
        )}
      >
        {children}
      </ul>
    ),
    ol: ({ children }) => <ol className="list-decimal space-y-1 pl-5">{children}</ol>,
    blockquote: ({ children }) => (
      <blockquote className="border-l-2 pl-3 text-muted-foreground">{children}</blockquote>
    ),
    hr: () => <hr className="my-2" />,
    table: ({ children }) => (
      <div className="overflow-x-auto rounded-lg border" data-scroll="">
        <table className="w-full border-collapse">{children}</table>
      </div>
    ),
    thead: ({ children }) => <thead className="bg-muted/40">{children}</thead>,
    tr: ({ children }) => <tr className="border-b last:border-b-0">{children}</tr>,
    th: ({ children, align }) => (
      <th
        align={align as ComponentProps<"th">["align"]}
        className="px-3 py-1.5 text-left font-medium"
      >
        {children}
      </th>
    ),
    td: ({ children, align }) => (
      <td align={align as ComponentProps<"td">["align"]} className="px-3 py-1.5 align-top">
        {children}
      </td>
    ),
    pre: ({ children }) => (
      // A block that scrolls sideways is reached by the keyboard, to be read whole.
      <pre
        tabIndex={0}
        className="overflow-x-auto rounded-lg border bg-muted/40 p-3 font-mono text-xs"
        data-scroll=""
      >
        {children}
      </pre>
    ),
    code: ({ children, className }) =>
      className?.includes("hljs") || className?.startsWith("language-") ? (
        <code className={className}>{children}</code>
      ) : (
        <code className={inlineCode}>{children}</code>
      ),
    input: ({ checked }) => (
      <input type="checkbox" checked={checked} disabled readOnly className="mr-1.5 align-middle" />
    ),
  };
}

/** The readme of a package or an extension, drawn as GitHub draws it. */
export function Readme({
  source,
  repository,
  className,
}: {
  source: string;
  repository?: ReadmeRepository;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "readme flex flex-col gap-3 text-sm leading-relaxed [overflow-wrap:anywhere] [&_[align=center]]:text-center [&_[align=right]]:text-right [&_img]:max-w-full",
        className,
      )}
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[
          rehypeRaw,
          [rehypeSanitize, SCHEMA],
          [rehypeHighlight, { detect: false, ignoreMissing: true }],
        ]}
        components={componentsOf(repository)}
        urlTransform={(url) => url}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}
