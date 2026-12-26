## A Markdown file

| Cond. | Expected                                                                                                                                                       | Status and test                                  |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| N     | Opens with its preview beside its source; either can be shown alone.                                                                                           | covered: `web/markdown-file.test.tsx`            |
| B     | In a narrow panel, the preview goes under the source.                                                                                                          | covered: `web/markdown-file.test.tsx`            |
| B     | When a draft appears, the views and tools of the file row stay where they were, wide or narrow (a click aimed at a view never lands on « Discard the draft »). | covered: `web/markdown-file.test.tsx`            |
| N     | The bar between source and preview is dragged or moved with the arrows, shares the width again on a double click, and the width is kept.                       | covered: `web/components/ui/split-pane.test.tsx` |
