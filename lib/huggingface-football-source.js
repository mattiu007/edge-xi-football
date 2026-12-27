import { asyncBufferFromUrl, parquetMetadataAsync, parquetSchema, parquetReadObjects } from 'hyparquet';

export const HF_DATASET = 'eatpizzanot/soccer-dataset';
export const HF_SOURCE_URL = 'https://huggingface.co/datasets/eatpizzanot/soccer-dataset';
const HF_BASE = HF_SOURCE_URL + '/resolve/main/';

export const HF_TARGETS = [
  { apiFootballId: 39, name: 'Premier League', country: 'England' },
  { apiFootballId: 66, name: 'Coupe de France', country: 'France' },
  { apiFootballId: 137, name: 'Coppa Italia', country: 'Italy' },
  { apiFootballId: 40, name: 'Championship', country: 'England' },
  { apiFootballId: 41, name: 'League One', country: 'England' },
  { apiFootballId: 42, name: 'League Two', country: 'England' },
  { apiFootballId: 43, name: 'National League', country: 'England' },
  { apiFootballId: 45, name: 'FA Cup', country: 'England' },
  { apiFootballId: 1156, name: 'National League Cup', country: 'England' },
  { apiFootballId: 323, name: 'Indian Super League', country: 'India' },
  { apiFootballId: 262, name: 'Liga MX', country: 'Mexico' },
  { apiFootballId: 112, name: 'Welsh Cup', country: 'Wales' },
  { apiFootballId: 263, name: 'Liga de Expansión MX', country: 'Mexico' },
  { apiFootballId: 255, name: 'USL Championship', country: 'USA' },
  { apiFootballId: 1168, name: 'FIFA Intercontinental Cup', country: 'World' }
];

export async function openHfParquet(filename) {
  const url = HF_BASE + filename;
  const file = await asyncBufferFromUrl({ url });
  const metadata = await parquetMetadataAsync(file);
  const schema = parquetSchema(metadata);
  return {
    file,
    metadata,
    rows: Number(metadata.num_rows),
    columns: schema.children.map(child => child.element.name),
    url
  };
}

export async function inspectHfParquetSource() {
  const files = [
    'fixtures.parquet',
    'teams.parquet',
    'leagues.parquet',
    'league_catalogue.parquet',
    'match_stats.parquet',
    'odds.parquet',
    'xg_training.parquet'
  ];
  const summaries = await Promise.all(files.map(async filename => {
    const result = await openHfParquet(filename);
    return { filename, rows: result.rows, columns: result.columns, url: result.url };
  }));
  return {
    ok: true,
    read_only: true,
    database_writes: 0,
    sportapi_requests: 0,
    source: HF_DATASET,
    source_url: HF_SOURCE_URL,
    license: 'CC BY 4.0',
    access_method: 'Direct Parquet reads over HTTP byte ranges. No SportAPI calls and no full-file downloads required for metadata.',
    files: summaries
  };
}

export async function readHfParquetRows(file, columns, rowStart, rowEnd) {
  return parquetReadObjects({ file, columns, rowStart, rowEnd });
}
