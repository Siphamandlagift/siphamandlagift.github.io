// MARC21/RDA/Dublin Core support for the Library catalog — kept in its own file since none of
// this is Angular-specific (plain parsing/serialization functions over LibraryResourceRecord/
// LibraryAuthorityRecord), unlike the rest of admin-profile.component.ts.
//
// Scope notes (what this deliberately does and doesn't do):
// - MARC21 import reads BOTH ISO 2709 (the classic binary ".mrc" interchange format most ILS
//   systems export) and MARCXML (an equally standard, easier-to-inspect XML serialization of the
//   same field model) — see parseMarcIso2709/parseMarcXml.
// - MARC21 export only writes MARCXML, not binary ISO 2709. MARCXML is itself a fully valid,
//   widely-accepted MARC21 interchange format (Library of Congress's own schema for it), so this
//   isn't a step down in standards compliance — it's a deliberate choice to keep the export side
//   of this module a fraction of the size of a byte-exact ISO 2709 writer, for a format admins can
//   actually open and sanity-check in a text editor. Re-importing a record this module exported
//   round-trips cleanly either way, since parseMarcXml reads it straight back.
// - RDA support covers its three "3M" elements (content/media/carrier type — MARC 336/337/338),
//   not the whole RDA element set (no separate "statement of responsibility", no RDA relationship
//   designators, etc.) — those three are what a cataloguer actually fills in day to day and are
//   the easiest to get wrong without a fixed term list, which is why they're the ones this app
//   gives dropdowns for.
// - Mapping a MARC/bibliographic record onto this app's own schema is necessarily lossy in both
//   directions — MARC has no field for "reader-facing genre" (LIBRARY_GENRES) or "which SA city
//   shelves this", and this app's schema has no field for most of MARC's fixed/control fields
//   (006/007/008 beyond language, series fields, notes fields, etc.). Import fills in a sensible
//   default (and flags it) wherever a required field here has no real MARC equivalent, rather than
//   failing the whole record.

import type { LibraryAuthorityRecord, LibraryResourceInput, LibraryResourceRecord, LibraryResourceType } from './training-manager-data.service';

// --- RDA content/media/carrier type (the "3M" elements, MARC 336/337/338) ------------------------
// Trimmed to the terms actually relevant to a mixed book/e-resource/research-material catalog like
// this one, not RDA's full term list (which also covers things like three-dimensional forms,
// tactile text, and other carriers this app has no use for).
export const RDA_CONTENT_TYPES: ReadonlyArray<{ term: string; code: string }> = [
  { term: 'text', code: 'txt' },
  { term: 'still image', code: 'sti' },
  { term: 'cartographic image', code: 'cri' },
  { term: 'notated music', code: 'ntm' },
  { term: 'computer program', code: 'cop' },
  { term: 'computer dataset', code: 'cod' },
  { term: 'spoken word', code: 'spw' },
  { term: 'performed music', code: 'prm' },
  { term: 'two-dimensional moving image', code: 'tdi' },
];

export const RDA_MEDIA_TYPES: ReadonlyArray<{ term: string; code: string }> = [
  { term: 'unmediated', code: 'n' },
  { term: 'computer', code: 'c' },
  { term: 'audio', code: 's' },
  { term: 'video', code: 'v' },
  { term: 'microform', code: 'h' },
  { term: 'projected', code: 'g' },
];

export const RDA_CARRIER_TYPES: ReadonlyArray<{ term: string; code: string }> = [
  { term: 'volume', code: 'nc' },
  { term: 'online resource', code: 'cr' },
  { term: 'computer disc', code: 'cd' },
  { term: 'sheet', code: 'sh' },
  { term: 'audio disc', code: 'sd' },
  { term: 'videodisc', code: 'vd' },
  { term: 'microfiche', code: 'he' },
];

// --- A small ISO 639-2 code map — common South African official languages plus widely-seen ------
// international ones. Only used to turn a MARC 008/041 language CODE into a readable name on
// import (export reverses the same map); an unrecognised code is left as-is (uppercased) rather
// than guessed at.
const MARC_LANGUAGE_CODE_TO_NAME: Readonly<Record<string, string>> = {
  eng: 'English', afr: 'Afrikaans', zul: 'isiZulu', xho: 'isiXhosa', nso: 'Sepedi',
  tsn: 'Setswana', sot: 'Sesotho', ssw: 'siSwati', ven: 'Tshivenda', tso: 'Xitsonga',
  nbl: 'isiNdebele', fre: 'French', ger: 'German', por: 'Portuguese', spa: 'Spanish',
  ita: 'Italian', chi: 'Chinese', ara: 'Arabic', und: 'Undetermined',
};
const LANGUAGE_NAME_TO_MARC_CODE: Readonly<Record<string, string>> = Object.fromEntries(
  Object.entries(MARC_LANGUAGE_CODE_TO_NAME).map(([code, name]) => [name.toLowerCase(), code]),
);

// --- MARC record model ----------------------------------------------------------------------------
export type MarcField = {
  tag: string;
  // Absent for a control field (tag < '010'); always 2 characters for a data field, each either a
  // real indicator value or ' ' (MARC's own convention for "not used").
  indicators?: string;
  // Present for a data field; absent (use `value` instead) for a control field.
  subfields?: Array<{ code: string; value: string }>;
  // Present for a control field only.
  value?: string;
};

export type MarcRecord = {
  leader: string;
  fields: MarcField[];
};

function getSubfield(field: MarcField, code: string): string | undefined {
  return field.subfields?.find((subfield) => subfield.code === code)?.value;
}

function getSubfields(field: MarcField, code: string): string[] {
  return (field.subfields ?? []).filter((subfield) => subfield.code === code).map((subfield) => subfield.value);
}

function fieldsByTag(record: MarcRecord, tag: string): MarcField[] {
  return record.fields.filter((field) => field.tag === tag);
}

// --- ISO 2709 (binary ".mrc") reader ---------------------------------------------------------------
// A MARC21 record on disk is: a 24-byte leader, a directory of 12-byte entries (tag + length +
// start-position, no separators), a field-terminator (0x1E) ending the directory, then the field
// data itself (each field ending in 0x1E, the whole record ending in 0x1D). This is the same
// structure every MARC21-producing ILS writes, so reading it back is entirely mechanical — no
// format-specific quirks to special-case.
const FIELD_TERMINATOR = 0x1e;
const RECORD_TERMINATOR = 0x1d;
const SUBFIELD_DELIMITER = 0x1f;

export function parseMarcIso2709(buffer: ArrayBuffer): MarcRecord[] {
  const bytes = new Uint8Array(buffer);
  const records: MarcRecord[] = [];
  let offset = 0;

  while (offset < bytes.length) {
    // A trailing newline/whitespace after the last record's terminator is common in files that
    // have been hand-edited or concatenated — not a new record to parse.
    if (bytes.length - offset < 24) {
      break;
    }

    const recordLength = Number(decodeAscii(bytes, offset, 5));
    if (!Number.isFinite(recordLength) || recordLength <= 0) {
      break;
    }

    const recordBytes = bytes.subarray(offset, offset + recordLength);
    const leader = decodeAscii(recordBytes, 0, 24);
    const baseAddress = Number(decodeAscii(recordBytes, 12, 5));

    const directoryBytes = recordBytes.subarray(24, baseAddress - 1);
    const fields: MarcField[] = [];

    for (let directoryOffset = 0; directoryOffset + 12 <= directoryBytes.length; directoryOffset += 12) {
      const tag = decodeAscii(directoryBytes, directoryOffset, 3);
      const fieldLength = Number(decodeAscii(directoryBytes, directoryOffset + 3, 4));
      const fieldStart = Number(decodeAscii(directoryBytes, directoryOffset + 7, 5));
      const fieldBytes = recordBytes.subarray(baseAddress + fieldStart, baseAddress + fieldStart + fieldLength - 1);

      if (tag.startsWith('00')) {
        fields.push({ tag, value: decodeAscii(fieldBytes, 0, fieldBytes.length) });
        continue;
      }

      const indicators = decodeAscii(fieldBytes, 0, 2);
      const subfields: Array<{ code: string; value: string }> = [];
      let cursor = 2;
      while (cursor < fieldBytes.length) {
        if (fieldBytes[cursor] !== SUBFIELD_DELIMITER) {
          cursor += 1;
          continue;
        }
        const code = decodeAscii(fieldBytes, cursor + 1, 1);
        let valueEnd = cursor + 2;
        while (valueEnd < fieldBytes.length && fieldBytes[valueEnd] !== SUBFIELD_DELIMITER) {
          valueEnd += 1;
        }
        subfields.push({ code, value: decodeAscii(fieldBytes, cursor + 2, valueEnd - (cursor + 2)) });
        cursor = valueEnd;
      }

      fields.push({ tag, indicators, subfields });
    }

    records.push({ leader, fields });
    offset += recordLength;

    // Skip a lone record-terminator byte some exporters add between records (others fold it into
    // the record's own stated length already, which recordLength above already accounted for).
    if (offset < bytes.length && bytes[offset] === RECORD_TERMINATOR) {
      offset += 1;
    }
  }

  return records;
}

function decodeAscii(bytes: Uint8Array, start: number, length: number): string {
  let result = '';
  for (let i = start; i < start + length && i < bytes.length; i += 1) {
    result += String.fromCharCode(bytes[i]);
  }
  return result;
}

// --- MARCXML reader ----------------------------------------------------------------------------
export function parseMarcXml(xmlText: string): MarcRecord[] {
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('That file is not valid MARCXML — it could not be parsed as XML.');
  }

  return Array.from(doc.getElementsByTagName('record')).map((recordElement) => {
    const leaderElement = recordElement.getElementsByTagName('leader')[0];
    const leader = (leaderElement?.textContent ?? '').padEnd(24, ' ');
    const fields: MarcField[] = [];

    Array.from(recordElement.children).forEach((child) => {
      const localName = child.localName;
      if (localName === 'controlfield') {
        const tag = child.getAttribute('tag') ?? '';
        fields.push({ tag, value: child.textContent ?? '' });
        return;
      }
      if (localName === 'datafield') {
        const tag = child.getAttribute('tag') ?? '';
        const indicators = `${child.getAttribute('ind1') ?? ' '}${child.getAttribute('ind2') ?? ' '}`;
        const subfields = Array.from(child.children)
          .filter((subfieldElement) => subfieldElement.localName === 'subfield')
          .map((subfieldElement) => ({ code: subfieldElement.getAttribute('code') ?? '', value: subfieldElement.textContent ?? '' }));
        fields.push({ tag, indicators, subfields });
      }
    });

    return { leader, fields };
  });
}

// --- Import mapping: a MarcRecord -> this app's own schema --------------------------------------
export type MarcImportRow = {
  input: LibraryResourceInput;
  // Not yet resolved to a LibraryAuthorityRecord id — the caller (the component, which has access
  // to the live libraryAuthorities() list and the create-authority endpoint) matches each of these
  // against an existing authority record by preferredTerm/variant, or creates a new local one, and
  // only then fills in input.subjectHeadingIds/authorAuthorityId.
  subjectTerms: Array<{ preferredTerm: string; sourceUri: string | null }>;
  authorTerm: { preferredTerm: string; sourceUri: string | null } | null;
  // Surfaced in the import preview as a plain note, not a blocking issue — the record still
  // imports, just with a value the admin should sanity-check afterward.
  defaultedFields: string[];
};

function lccnUriFromSubfield0(field: MarcField): string | null {
  const raw = getSubfield(field, '0') ?? getSubfield(field, '1');
  if (!raw) {
    return null;
  }
  // LC authority records are commonly linked via a raw LCCN (e.g. "(DLC)sh 85001234") or already a
  // full id.loc.gov URI — normalise to the URI form when it's recognisably one or the other,
  // otherwise leave it out rather than fabricate a URI from a shape we don't recognise.
  if (raw.startsWith('http')) {
    return raw.trim();
  }
  return null;
}

function guessGenreFromText(text: string, genreOptions: readonly string[]): string | null {
  const lowerText = text.toLowerCase();
  return genreOptions.find((genre) => lowerText.includes(genre.toLowerCase())) ?? null;
}

export function mapMarcRecordToImportRow(
  record: MarcRecord,
  options: { genreOptions: readonly string[]; defaultGenre: string; defaultBookLocation: string },
): MarcImportRow {
  const defaultedFields: string[] = [];

  const titleField = fieldsByTag(record, '245')[0];
  const titleA = (titleField ? getSubfield(titleField, 'a') : '') ?? '';
  const titleB = (titleField ? getSubfield(titleField, 'b') : '') ?? '';
  const title = `${titleA} ${titleB}`.trim().replace(/\s*[/:;]\s*$/, '') || 'Untitled';

  const authorField = fieldsByTag(record, '100')[0] ?? fieldsByTag(record, '110')[0] ?? fieldsByTag(record, '111')[0];
  const authorName = authorField ? (getSubfield(authorField, 'a') ?? '').replace(/[,.]\s*$/, '') : '';
  const authorDates = authorField ? getSubfield(authorField, 'd') : undefined;
  const authorTerm = authorName
    ? { preferredTerm: authorDates ? `${authorName}, ${authorDates}` : authorName, sourceUri: lccnUriFromSubfield0(authorField!) }
    : null;
  if (!authorName) {
    defaultedFields.push('author');
  }

  const linkField = fieldsByTag(record, '856')[0];
  const link = linkField ? getSubfield(linkField, 'u') ?? '' : '';
  const type: LibraryResourceType = link ? 'electronic-resource' : 'book';

  const publisherField = fieldsByTag(record, '264')[0] ?? fieldsByTag(record, '260')[0];
  const publisher = publisherField ? (getSubfield(publisherField, 'b') ?? '').replace(/[,.]\s*$/, '') : '';
  const rawDate = publisherField ? getSubfield(publisherField, 'c') ?? '' : '';
  const yearMatch = rawDate.match(/\d{4}/);
  const publicationYear = yearMatch ? Number(yearMatch[0]) : null;

  const editionField = fieldsByTag(record, '250')[0];
  const edition = editionField ? (getSubfield(editionField, 'a') ?? '').replace(/[,.]\s*$/, '') : '';

  const isbnField = fieldsByTag(record, '020')[0] ?? fieldsByTag(record, '022')[0];
  const rawIsbn = isbnField ? getSubfield(isbnField, 'a') ?? '' : '';
  const isbn = rawIsbn.replace(/\s*\(.*\)\s*$/, '').trim();

  const classificationField = fieldsByTag(record, '082')[0] ?? fieldsByTag(record, '050')[0];
  const classification = classificationField ? getSubfield(classificationField, 'a') ?? '' : '';

  const languageField = fieldsByTag(record, '041')[0];
  const languageCode = (languageField ? getSubfield(languageField, 'a') : '')?.trim().toLowerCase();
  const language = languageCode ? (MARC_LANGUAGE_CODE_TO_NAME[languageCode] ?? languageCode.toUpperCase()) : 'English';
  if (!languageCode) {
    defaultedFields.push('language');
  }

  const contentTypeField = fieldsByTag(record, '336')[0];
  const contentType = contentTypeField ? getSubfield(contentTypeField, 'a') ?? '' : '';
  const mediaTypeField = fieldsByTag(record, '337')[0];
  const mediaType = mediaTypeField ? getSubfield(mediaTypeField, 'a') ?? '' : '';
  const carrierTypeField = fieldsByTag(record, '338')[0];
  const carrierType = carrierTypeField ? getSubfield(carrierTypeField, 'a') ?? '' : '';

  const subjectTerms = [...fieldsByTag(record, '650'), ...fieldsByTag(record, '651'), ...fieldsByTag(record, '655')]
    .map((field) => {
      const parts = [
        ...getSubfields(field, 'a'),
        ...getSubfields(field, 'x'),
        ...getSubfields(field, 'y'),
        ...getSubfields(field, 'z'),
        ...getSubfields(field, 'v'),
      ].map((part) => part.replace(/[.,]\s*$/, ''));
      return { preferredTerm: parts.join(' -- '), sourceUri: lccnUriFromSubfield0(field) };
    })
    .filter((term) => term.preferredTerm);

  const genreText = subjectTerms.map((term) => term.preferredTerm).join(' ');
  const guessedGenre = guessGenreFromText(genreText, options.genreOptions);
  const genre = guessedGenre ?? options.defaultGenre;
  if (!guessedGenre) {
    defaultedFields.push('genre');
  }

  if (type === 'book') {
    defaultedFields.push('location');
  }

  const input: LibraryResourceInput = {
    type,
    title,
    author: authorTerm?.preferredTerm ?? 'Unknown',
    language,
    genre,
    totalCopies: type === 'book' ? 1 : null,
    link: type === 'book' ? null : (link || null),
    location: type === 'book' ? options.defaultBookLocation : '',
    isbn,
    publisher,
    publicationYear,
    edition,
    classification,
    barcode: '',
    shareableForInterlibraryLoan: false,
    contentType,
    mediaType,
    carrierType,
    subjectHeadingIds: [],
    authorAuthorityId: null,
  };

  return { input, subjectTerms, authorTerm, defaultedFields };
}

// --- Export: this app's schema -> MARCXML --------------------------------------------------------
function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function buildMarcRecordForResource(resource: LibraryResourceRecord, authoritiesById: Map<string, LibraryAuthorityRecord>): MarcRecord {
  const fields: MarcField[] = [];

  fields.push({ tag: '008', value: ''.padEnd(40, ' ') });

  const languageCode = LANGUAGE_NAME_TO_MARC_CODE[resource.language.toLowerCase()] ?? 'und';
  fields.push({ tag: '041', indicators: '0 ', subfields: [{ code: 'a', value: languageCode }] });

  const authorAuthority = resource.authorAuthorityId ? authoritiesById.get(resource.authorAuthorityId) : undefined;
  const authorSubfields: Array<{ code: string; value: string }> = [{ code: 'a', value: resource.author }];
  if (authorAuthority?.sourceUri) {
    authorSubfields.push({ code: '0', value: authorAuthority.sourceUri });
  }
  fields.push({ tag: '100', indicators: '1 ', subfields: authorSubfields });

  fields.push({ tag: '245', indicators: '10', subfields: [{ code: 'a', value: resource.title }] });

  if (resource.edition) {
    fields.push({ tag: '250', indicators: '  ', subfields: [{ code: 'a', value: resource.edition }] });
  }

  if (resource.publisher || resource.publicationYear) {
    const subfields: Array<{ code: string; value: string }> = [];
    if (resource.publisher) subfields.push({ code: 'b', value: resource.publisher });
    if (resource.publicationYear) subfields.push({ code: 'c', value: String(resource.publicationYear) });
    fields.push({ tag: '264', indicators: ' 1', subfields });
  }

  if (resource.isbn) {
    fields.push({ tag: resource.type === 'book' ? '020' : '022', indicators: '  ', subfields: [{ code: 'a', value: resource.isbn }] });
  }

  if (resource.classification) {
    fields.push({ tag: '082', indicators: '0 ', subfields: [{ code: 'a', value: resource.classification }] });
  }

  if (resource.contentType) {
    fields.push({ tag: '336', indicators: '  ', subfields: [{ code: 'a', value: resource.contentType }] });
  }
  if (resource.mediaType) {
    fields.push({ tag: '337', indicators: '  ', subfields: [{ code: 'a', value: resource.mediaType }] });
  }
  if (resource.carrierType) {
    fields.push({ tag: '338', indicators: '  ', subfields: [{ code: 'a', value: resource.carrierType }] });
  }

  resource.subjectHeadingIds.forEach((authorityId) => {
    const authority = authoritiesById.get(authorityId);
    if (!authority) return;
    const subfields: Array<{ code: string; value: string }> = [{ code: 'a', value: authority.preferredTerm }];
    if (authority.sourceUri) subfields.push({ code: '0', value: authority.sourceUri });
    fields.push({ tag: '650', indicators: ' 0', subfields });
  });

  if (resource.link) {
    fields.push({ tag: '856', indicators: '40', subfields: [{ code: 'u', value: resource.link }] });
  }

  // Record length (00-04) and base address of data (12-16) are only meaningful for a byte-offset
  // ISO 2709 directory, which this export format (MARCXML) doesn't have — left as spaces, same as
  // real MARCXML producers do, rather than computing a byte offset nothing here reads back.
  const leader = '     nam a22     4a 4500';
  return { leader, fields };
}

export function serializeMarcRecordsToXml(records: MarcRecord[]): string {
  const recordsXml = records.map((record) => {
    const fieldsXml = record.fields.map((field) => {
      if (field.subfields === undefined) {
        return `    <controlfield tag="${field.tag}">${escapeXml(field.value ?? '')}</controlfield>`;
      }
      const subfieldsXml = field.subfields.map((subfield) => `      <subfield code="${subfield.code}">${escapeXml(subfield.value)}</subfield>`).join('\n');
      const ind1 = field.indicators?.[0] ?? ' ';
      const ind2 = field.indicators?.[1] ?? ' ';
      return `    <datafield tag="${field.tag}" ind1="${ind1}" ind2="${ind2}">\n${subfieldsXml}\n    </datafield>`;
    }).join('\n');

    return `  <record>\n    <leader>${escapeXml(record.leader)}</leader>\n${fieldsXml}\n  </record>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<collection xmlns="http://www.loc.gov/MARC21/slim">\n${recordsXml}\n</collection>\n`;
}

// --- Export: this app's schema -> simple Dublin Core XML -----------------------------------------
export function buildDublinCoreXmlForResources(resources: LibraryResourceRecord[], authoritiesById: Map<string, LibraryAuthorityRecord>): string {
  const recordsXml = resources.map((resource) => {
    const subjects = [
      resource.genre,
      ...resource.subjectHeadingIds.map((id) => authoritiesById.get(id)?.preferredTerm).filter((term): term is string => Boolean(term)),
    ];
    const identifier = resource.isbn || resource.barcode || resource.id;

    const elements = [
      `    <dc:title>${escapeXml(resource.title)}</dc:title>`,
      `    <dc:creator>${escapeXml(resource.author)}</dc:creator>`,
      ...subjects.map((subject) => `    <dc:subject>${escapeXml(subject)}</dc:subject>`),
      resource.publisher ? `    <dc:publisher>${escapeXml(resource.publisher)}</dc:publisher>` : null,
      resource.publicationYear ? `    <dc:date>${resource.publicationYear}</dc:date>` : null,
      `    <dc:type>${escapeXml(resource.type)}</dc:type>`,
      resource.carrierType ? `    <dc:format>${escapeXml(resource.carrierType)}</dc:format>` : null,
      identifier ? `    <dc:identifier>${escapeXml(identifier)}</dc:identifier>` : null,
      `    <dc:language>${escapeXml(resource.language)}</dc:language>`,
      resource.link ? `    <dc:relation>${escapeXml(resource.link)}</dc:relation>` : null,
    ].filter((element): element is string => element !== null);

    return `  <record xmlns:dc="http://purl.org/dc/elements/1.1/">\n${elements.join('\n')}\n  </record>`;
  }).join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<records>\n${recordsXml}\n</records>\n`;
}
