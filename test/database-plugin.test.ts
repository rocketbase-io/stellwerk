import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterAll, describe, expect, it } from 'vitest'
import {
  dataQuery,
  isSafeFilter,
  isUnboundedWrite,
  isWrite,
  splitStatements,
  statementAt,
} from '../plugins/database/shared/sql'
import {
  detectConnections,
  fromCompose,
  fromEnv,
  fromSpring,
  isBroadRoot,
  parseDbUrl,
  parseEnvFile,
} from '../plugins/database/src/detect'
import { openSqlite } from '../plugins/database/src/drivers/sqlite'

describe('splitStatements', () => {
  it('trennt an ; außerhalb von Strings und Kommentaren', () => {
    const text = 'SELECT \'a;b\';\n-- x; y\nSELECT 2; /* ; */ SELECT "c;d"'
    expect(splitStatements(text, 'postgres').map((s) => s.text)).toEqual([
      "SELECT 'a;b'",
      '-- x; y\nSELECT 2',
      '/* ; */ SELECT "c;d"',
    ])
  })

  it('kennt Dollar-Quotes in Postgres', () => {
    const fn = 'CREATE FUNCTION f() RETURNS int AS $body$ BEGIN RETURN 1; END; $body$ LANGUAGE plpgsql'
    expect(splitStatements(`${fn};\nSELECT 1`, 'postgres').map((s) => s.text)).toEqual([fn, 'SELECT 1'])
  })

  it('kennt Backticks, # und Backslash in MySQL', () => {
    const text = "SELECT `a;b` FROM t WHERE x = 'it\\'s;'; # c;\nSELECT 2"
    expect(splitStatements(text, 'mysql').map((s) => s.text)).toEqual([
      "SELECT `a;b` FROM t WHERE x = 'it\\'s;'",
      '# c;\nSELECT 2',
    ])
  })

  it('lässt leere Anweisungen und reine Kommentare weg', () => {
    expect(splitStatements(';;  \n-- nur Kommentar\n', 'sqlite')).toEqual([])
  })
})

describe('statementAt', () => {
  const text = 'SELECT 1;\n\nSELECT 2;\nSELECT 3'
  it('findet die Anweisung unter dem Cursor', () => {
    expect(statementAt(text, text.indexOf('2'), 'postgres')?.text).toBe('SELECT 2')
    expect(statementAt(text, text.length, 'postgres')?.text).toBe('SELECT 3')
  })
  it('nimmt direkt hinter dem Semikolon noch die Anweisung davor', () => {
    expect(statementAt(text, text.indexOf(';') + 1, 'postgres')?.text).toBe('SELECT 1')
  })
  it('nimmt in der Leerzeile die Anweisung davor', () => {
    expect(statementAt(text, text.indexOf('\n\n') + 1, 'postgres')?.text).toBe('SELECT 1')
  })
})

describe('Schreibzugriffe', () => {
  it('erkennt ändernde Anweisungen', () => {
    expect(isWrite('select * from t')).toBe(false)
    expect(isWrite('-- c\n  update t set a = 1 where id = 2')).toBe(true)
    expect(isWrite('WITH x AS (DELETE FROM t RETURNING *) SELECT * FROM x')).toBe(true)
    expect(isWrite("WITH x AS (SELECT 'delete') SELECT * FROM x")).toBe(false)
    expect(isWrite('drop table t')).toBe(true)
  })
  it('erkennt UPDATE/DELETE ohne WHERE', () => {
    expect(isUnboundedWrite('DELETE FROM t')).toBe(true)
    expect(isUnboundedWrite("UPDATE t SET note = 'where'")).toBe(true)
    expect(isUnboundedWrite('DELETE FROM t WHERE id = 1')).toBe(false)
    expect(isUnboundedWrite('SELECT 1')).toBe(false)
  })
})

describe('dataQuery', () => {
  it('quotet Bezeichner je Dialekt und setzt Filter auf eigene Zeilen', () => {
    expect(
      dataQuery('postgres', 'public', 'User', {
        where: 'id > 1 -- x',
        orderBy: { column: 'na"me', desc: true },
        limit: 50,
        offset: 100,
      }),
    ).toBe('SELECT * FROM "public"."User"\nWHERE id > 1 -- x\n\nORDER BY "na""me" DESC\nLIMIT 50 OFFSET 100')
    expect(dataQuery('mysql', 'app', 'orders', { where: '', orderBy: null, limit: 10, offset: 0 })).toBe(
      'SELECT * FROM `app`.`orders`\nLIMIT 10 OFFSET 0',
    )
    expect(dataQuery('sqlite', 'main', 't', { where: '', orderBy: null, limit: 1, offset: 0 })).toBe(
      'SELECT * FROM "t"\nLIMIT 1 OFFSET 0',
    )
  })
  it('lässt keine zweite Anweisung im Filter zu', () => {
    expect(isSafeFilter("name = 'a;b';", 'postgres')).toBe(true)
    expect(isSafeFilter('1=1; DROP TABLE t', 'postgres')).toBe(false)
  })
})

describe('parseDbUrl', () => {
  it('liest JDBC- und URL-Formen', () => {
    expect(parseDbUrl('jdbc:postgresql://db.local:5433/app?ssl=true')).toEqual({
      dialect: 'postgres',
      host: 'db.local',
      port: 5433,
      database: 'app',
    })
    expect(parseDbUrl('postgres://u%40x:p%3Aw@localhost/shop')).toMatchObject({
      user: 'u@x',
      password: 'p:w',
      port: 5432,
      database: 'shop',
    })
    expect(parseDbUrl('jdbc:mariadb://127.0.0.1/crm')).toMatchObject({
      dialect: 'mysql',
      port: 3306,
      database: 'crm',
    })
    expect(parseDbUrl('r2dbc:postgresql://h:1/d')).toMatchObject({ dialect: 'postgres', host: 'h', port: 1 })
    expect(parseDbUrl('jdbc:sqlite:data/app.db')).toEqual({ dialect: 'sqlite', file: 'data/app.db' })
    expect(parseDbUrl('jdbc:h2:mem:test')).toBeNull()
  })
})

describe('Erkennung', () => {
  it('Spring YAML mit Profilen, Platzhaltern und gepunkteten Schlüsseln', () => {
    const yml = `spring:
  datasource:
    url: jdbc:postgresql://\${DB_HOST:localhost}:5432/app
    username: app
    password: \${DB_PASSWORD:secret}
---
spring.datasource.url: jdbc:mysql://other:3307/x
`
    expect(fromSpring(yml, true, { DB_HOST: 'pg' })).toEqual([
      { dialect: 'postgres', host: 'pg', port: 5432, database: 'app', user: 'app', password: 'secret' },
      { dialect: 'mysql', host: 'other', port: 3307, database: 'x' },
    ])
  })

  it('Spring Properties', () => {
    const props =
      '# x\nspring.datasource.url=jdbc:postgresql://localhost/db\nspring.datasource.username = sa\n'
    expect(fromSpring(props, false, {})).toEqual([
      { dialect: 'postgres', host: 'localhost', port: 5432, database: 'db', user: 'sa' },
    ])
  })

  it('.env mit URL oder einzelnen Werten', () => {
    expect(fromEnv(parseEnvFile('DATABASE_URL="mysql://root:pw@localhost:3306/app"'))).toEqual([
      { dialect: 'mysql', host: 'localhost', port: 3306, database: 'app', user: 'root', password: 'pw' },
    ])
    expect(
      fromEnv(
        parseEnvFile(
          'DB_CONNECTION=pgsql\nDB_HOST=127.0.0.1\nDB_PORT=5544\nDB_DATABASE=l\nDB_USERNAME=u\nDB_PASSWORD=p # c',
        ),
      ),
    ).toEqual([
      { dialect: 'postgres', host: '127.0.0.1', port: 5544, database: 'l', user: 'u', password: 'p' },
    ])
    expect(fromEnv({ FOO: 'bar' })).toEqual([])
  })

  it('docker-compose mit Postgres und MariaDB', () => {
    const compose = `services:
  db:
    image: postgres:17
    environment:
      POSTGRES_USER: app
      POSTGRES_PASSWORD: \${PG_PW:-x}
      POSTGRES_DB: \${PG_DB:-main}
    ports: ["5433:5432"]
  maria:
    image: mariadb:11
    environment:
      - MARIADB_ROOT_PASSWORD=root
      - MARIADB_DATABASE=shop
    ports:
      - "127.0.0.1:3307:3306"
  internal:
    image: postgres:17
`
    expect(fromCompose(compose, { PG_PW: 'pw' })).toEqual([
      {
        name: 'db',
        dialect: 'postgres',
        host: 'localhost',
        port: 5433,
        user: 'app',
        password: 'pw',
        database: 'main',
      },
      {
        name: 'maria',
        dialect: 'mysql',
        host: '127.0.0.1',
        port: 3307,
        user: 'root',
        password: 'root',
        database: 'shop',
      },
    ])
  })

  it('isBroadRoot schützt Home und darüber', () => {
    expect(isBroadRoot('/Users/me', '/Users/me')).toBe(true)
    expect(isBroadRoot('/Users', '/Users/me')).toBe(true)
    expect(isBroadRoot('/', '/Users/me')).toBe(true)
    expect(isBroadRoot('/Users/me/dev/app', '/Users/me')).toBe(false)
  })
})

describe('Projekt durchsuchen und SQLite', () => {
  const root = mkdtempSync(join(tmpdir(), 'stellwerk-db-'))
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('findet Spring, .env, compose und SQLite-Dateien, ohne node_modules', () => {
    mkdirSync(join(root, 'src/main/resources'), { recursive: true })
    writeFileSync(
      join(root, 'src/main/resources/application-local.properties'),
      'spring.datasource.url=jdbc:postgresql://localhost:5432/app\nspring.datasource.password=pw\n',
    )
    writeFileSync(join(root, '.env'), 'DATABASE_URL=postgres://localhost:5432/app\n')
    writeFileSync(join(root, '.env.example'), 'DATABASE_URL=postgres://example/ignored\n')
    mkdirSync(join(root, 'node_modules/x'), { recursive: true })
    writeFileSync(
      join(root, 'node_modules/x/application.properties'),
      'spring.datasource.url=jdbc:mysql://nm/x\n',
    )
    writeFileSync(join(root, 'notes.db'), 'kein sqlite')
    const db = new DatabaseSync(join(root, 'data.sqlite'))
    db.exec(`CREATE TABLE author (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE book (id INTEGER PRIMARY KEY, author_id INTEGER REFERENCES author(id), title TEXT, cover BLOB, price REAL);
      CREATE INDEX book_title ON book(title);
      CREATE VIEW titles AS SELECT title FROM book;
      INSERT INTO author VALUES (1, 'Ada'), (2, 'Grace');
      INSERT INTO book VALUES (1, 1, 'Notes', x'00ff', 9.5), (2, 2, NULL, NULL, 12);`)
    db.close()

    const found = detectConnections(root)
    expect(found.map((f) => [f.config.dialect, f.source])).toEqual([
      ['postgres', 'src/main/resources/application-local.properties'],
      ['sqlite', 'data.sqlite'],
    ])
    expect(found[0].password).toBe('pw')
  })

  it('liest Schema, Struktur und Daten aus SQLite', async () => {
    const s = openSqlite({ file: join(root, 'data.sqlite'), readOnly: true })
    expect(await s.schemas()).toEqual({ schemas: ['main'], current: 'main' })
    expect(await s.objects('main')).toEqual([
      { name: 'author', kind: 'table' },
      { name: 'book', kind: 'table' },
      { name: 'titles', kind: 'view' },
    ])
    const st = await s.structure({ schema: 'main', table: 'book' }, 'table')
    expect(st.columns.map((c) => [c.name, c.primaryKey, c.nullable])).toEqual([
      ['id', true, false],
      ['author_id', false, true],
      ['title', false, true],
      ['cover', false, true],
      ['price', false, true],
    ])
    expect(st.indexes.map((i) => [i.name, i.columns])).toEqual([['book_title', ['title']]])
    expect(st.foreignKeys).toEqual([
      { name: 'fk_book_0', columns: ['author_id'], refSchema: null, refTable: 'author', refColumns: ['id'] },
    ])
    expect(st.ddl).toContain('CREATE TABLE book')
    expect(st.ddl).toContain('CREATE INDEX book_title')

    const r = await s.query(
      dataQuery('sqlite', 'main', 'book', {
        where: '',
        orderBy: { column: 'id', desc: false },
        limit: 2,
        offset: 0,
      }),
      1,
    )
    expect(r.columns.map((c) => [c.name, c.numeric])).toEqual([
      ['id', true],
      ['author_id', true],
      ['title', false],
      ['cover', false],
      ['price', true],
    ])
    expect(r.rows).toEqual([[1, 1, 'Notes', '\\x00ff', 9.5]])
    expect(r.more).toBe(true)
    expect(await s.completion()).toEqual({
      main: {
        author: ['id', 'name'],
        book: ['id', 'author_id', 'title', 'cover', 'price'],
        titles: ['title'],
      },
    })
    await expect(s.query("UPDATE author SET name = 'x'", 10)).rejects.toThrow(/readonly/)
    await s.close()
  })

  it('meldet geänderte Zeilen bei Schreibzugriffen', async () => {
    const s = openSqlite({ file: join(root, 'data.sqlite'), readOnly: false })
    const r = await s.query("UPDATE author SET name = name || '!' WHERE id > 0", 10)
    expect(r).toMatchObject({ columns: [], rowCount: 2, command: 'UPDATE' })
    await s.close()
  })
})
