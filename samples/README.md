# Sample manuscripts

The files in this folder are original short fiction written for this project. They exist only to exercise
chapter detection, splitting and review.

Every character, place and event in them is invented. Characters use first names only, and none of them refers
to a real person. The texts contain no personal data.

| File | Format | Chapter detection it exercises |
|---|---|---|
| `the-lantern-keeper.txt` | Plain text | Table of contents, plus numbered "Chapter One" headings |
| `ash-and-ember.md` | Markdown with front matter | Markdown headings |
| `the-lantern-keeper.docx` | Word, built from the `.txt` | Heading 1 styles turned into Markdown headings |
| `ash-and-ember.epub` | EPUB 3, built from the `.md` | Spine order, nav document skipped |

The `.docx` and `.epub` files are generated: run `npm run samples` after editing the text versions, and
`npm run samples:check` to confirm they are current (a test also checks this).

The recorded responses in `fixtures/replay-responses.json` are reviews of `ash-and-ember.md`, keyed by passage hash.
Editing that file changes the hashes, and the replay provider then falls back to the mock reviewer.
