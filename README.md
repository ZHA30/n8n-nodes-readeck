# n8n-nodes-readeck

Manage Readeck bookmarks, collections, highlights, and labels in n8n.

> [!NOTE]
> Connect with a Readeck URL and a Bearer token generated in Readeck's profile settings.

## Install

```sh
npm i @zha303050/n8n-nodes-readeck
```

## Features

Use Readeck's bookmark API with automatic pagination and one output item per record.

- **Bookmarks**: Create, retrieve, search, update, and delete bookmarks, with creation returning the ID before page extraction finishes.
- **Exports**: Read articles as HTML or Markdown text, or export individual bookmarks and entire labels or collections as EPUB files in a configurable binary field.
- **Sharing**: Generate public links or send bookmarks by email, optionally including notes and highlights.
- **Collections**: Create, list, retrieve, update, and delete saved bookmark filters.
- **Highlights**: List highlights globally or per bookmark, create XPath ranges relative to the article body, update colors, and delete highlights.
- **Labels**: List, retrieve, rename, and remove labels across bookmarks.
- **Profile**: Retrieve the authenticated user's profile and test credentials.
- **Updates**: Send only selected fields, preserving false and zero values and supporting explicit clearing of labels and publication dates.

## References

- [Readeck](https://readeck.org/)
- [Readeck API](https://codeberg.org/readeck/readeck/src/branch/main/docs/api)
- [n8n community nodes](https://docs.n8n.io/integrations/community-nodes/installation/)
