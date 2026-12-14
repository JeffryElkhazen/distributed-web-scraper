# Books & Literature Knowledge Graph Ontology

> **Track 1 — GraphRAG** fixed schema. All LLM extractions and deterministic Phase 1 selector mappings MUST conform strictly to these **6 node types** and **8 edge types** (`7` core + `1` bonus `LINKS_TO`). **Free-form relation names are strictly forbidden** and rejected at runtime by Zod validation and PostgreSQL `CHECK` constraints.

---

## 1. Node Types (6 Types)

| Node Type      | Canonical Key Format         | Same Entity When (Identity Rule)                                                                                                                                                                                                                                                                                                                  | Properties                                                                                       |
| :------------- | :--------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :----------------------------------------------------------------------------------------------- |
| **`Book`**     | `book:<normalized-title>`    | Same canonical title after stripping edition/recording suffixes (e.g. `(Version 4 Dramatic Reading)`, subtitle punctuation, leading whitespace/case); if a `Book` has an identical title across two sites (e.g., _Pride and Prejudice_ on LibriVox and Standard Ebooks), they merge into one `Book` node while retaining raw titles in `kg_alias` | `title`, `language`, `wordCount`, `readingTime`, `runtime`, `price`, `currency`, `rating`, `upc` |
| **`Author`**   | `author:<normalized-name>`   | Same canonical person name after stripping birth/death dates (e.g. `(1802 - 1870)`), honorifics (`Prof.`, `Dr.`), and punctuation, OR matched via Tier 2 compatible-initial / reversed-name rules                                                                                                                                                 | `name`, `lifeDates`                                                                              |
| **`Narrator`** | `narrator:<normalized-name>` | Same normalized reader/narrator name from LibriVox chapter tables (excluding generic placeholders like `Group` or `Unknown`)                                                                                                                                                                                                                      | `name`                                                                                           |
| **`Genre`**    | `genre:<normalized-name>`    | Same canonical lowercase subject/genre/category label after splitting compound tags and trimming trailing dates (e.g. `Published 1800 -1900`)                                                                                                                                                                                                     | `name`                                                                                           |
| **`Series`**   | `series:<normalized-name>`   | Same normalized book series or multi-part collection name                                                                                                                                                                                                                                                                                         | `name`                                                                                           |
| **`Site`**     | `site:<site-id>`             | Same Phase 1 source catalog identifier (`books-toscrape`, `librivox`, `standardebooks`, `test-server`)                                                                                                                                                                                                                                            | `name`, `domain`                                                                                 |

---

## 2. Edge Types (7 Core + 1 Bonus = 8 Types)

| Edge Type                | Allowed `From -> To`               | Properties                                         | Meaning & Provenance Source                                                                        |
| :----------------------- | :--------------------------------- | :------------------------------------------------- | :------------------------------------------------------------------------------------------------- |
| **`WROTE`**              | `Author -> Book`                   | `{ role?: string }`                                | Author wrote the book (deterministic from `site_fields.author` + LLM extraction)                   |
| **`NARRATED`**           | `Narrator -> Book`                 | `{ chapterCount?: number }`                        | Narrator read chapters of the audiobook (deterministic from `site_fields.readers` + chapter table) |
| **`IN_GENRE`**           | `Book -> Genre`                    | `{}`                                               | Book belongs to genre/subject/category (deterministic from `genre`, `subjects`, `category`)        |
| **`IN_SERIES`**          | `Book -> Series`                   | `{ position?: string \| number }`                  | Book is part of a series or collection (LLM extraction from descriptions/titles)                   |
| **`FOLLOWS`**            | `Book -> Book`                     | `{ kind?: 'sequel' \| 'adaptation' \| 'related' }` | Sequel, prequel, or dramatic-reading adaptation relationship between works                         |
| **`MENTIONS`**           | `Book -> Book` or `Book -> Author` | `{ context?: string }`                             | Book description/text references another book or author (enables cross-work traversal)             |
| **`PUBLISHED_ON`**       | `Book -> Site`                     | `{ format?, price?, wordCount?, runtime? }`        | Catalog availability of the book on a scraped site                                                 |
| **`LINKS_TO`** _(Bonus)_ | `Book -> Book`                     | `{ linkText?: string }`                            | Direct hyperlink edge imported from Phase 1 `page_links` between crawled documents                 |

---

## 3. Two-Tier Entity Resolution Rules

1. **Tier 1 — Strict Canonicalization (Deterministic, High Precision):**
   - Lowercase, NFKD Unicode normalize, strip diacritics, collapse whitespace.
   - **Authors:** strip parenthetical life dates (`(1775 - 1817)`), honorifics (`Prof.`, `Dr.`, `Mr.`, `Mrs.`, `Sir`), and convert `"Last, First"` to `"first last"`.
   - **Books:** strip LibriVox recording/version tags like `(Version 4 Dramatic Reading)`, `(Solo)`, `(Unabridged)`, trailing `"by <Author>"`, and standard catalog suffixes (`- Free ebook download - Standard Ebooks...`).
   - Raw original surface forms are always preserved in `kg_alias`.
2. **Tier 2 — Compatible Initial & Shared-Context Merging (Audited):**
   - When an entity has an abbreviated first name (e.g., `"J. Austen"` or `"A. Dumas"`), merge into an existing canonical `Author` node with the **same surname** and **compatible first initial** ONLY when context matches (e.g., overlapping book title or genre).
   - Every Tier 2 merge and cross-site merge is recorded in `kg_merge_audit` (`rule_name`, `canonical_name`, `merged_alias`, `confidence`, `source_url`) so 20+ merges can be hand-checked for precision in Part C.

---

## 4. Provenance & Update Guarantees

- **Every node and edge** stores at least one row in `kg_evidence` pointing to `(document_id, document_version, chunk_id, source_url, span)`.
- When a page advances to `document_version = N + 1`, all prior `kg_evidence` rows for `document_version < N + 1` are deleted, the new version is re-extracted, and any `kg_edge` or `kg_node` with zero remaining `kg_evidence` rows is pruned automatically.

---

## 5. Multi-Hop Questions Enabled by This Ontology

1. **2-Hop (Author + Narrator across sites):** _"Which narrators read LibriVox audiobooks written by authors who also appear on Standard Ebooks?"_ (`Author -> WROTE -> Book <- NARRATED <- Narrator`)
2. **2-Hop (Genre + Multi-Site Availability):** _"Which Romance books on Books to Scrape or LibriVox were written by Jane Austen, and what are their runtimes or prices?"_ (`Author -> WROTE -> Book -> IN_GENRE -> Genre` + `PUBLISHED_ON`)
3. **3-Hop (Series / Sequels / Mentions + Narrator):** _"What books follow or are mentioned alongside The Count of Monte Cristo, and who narrated them?"_ (`Book -> FOLLOWS|MENTIONS -> Book <- NARRATED <- Narrator`)
