# Translations

Pull approved strings from Fractal's localization product at runtime, so a typo
or a new language ships without a new build.

```js
Fractal.configure({
  apiKey: '...',
  endpoint: 'https://collector.getfractal.dev/v1/batch',
  translations: {
    apiUrl: 'https://getfractal.dev',
    locales: ['en', 'es', 'fr'],
    defaultLocale: 'en'
  }
});

await Fractal.translations.sync();
Fractal.translations.setLocale('es');
Fractal.translations.tr('hud.score', { score: 1200 });
```

`tr` interpolates `%{name}` placeholders — the same spelling the Godot and LÖVE
ports use, so a string written for one works in another. An unknown placeholder
is left visible rather than blanked, so a missing variable is obvious on screen.

A missing key returns the key itself. That is deliberate: an untranslated
string shows up as `menu.play` in a screenshot instead of rendering blank.

**Plurals.** Passing `count` looks for `<key>.one` or `<key>.other` first,
which covers English-style plurals without a CLDR table.

## Offline behaviour

1. The constructor applies the cached catalogs **before any network call**, so
   the first frame is translated even with no connection.
2. A successful sync writes the catalog and its `ETag` to storage.
3. A `304` keeps the cache.
4. A failed sync keeps the cache and reports the failure; nothing regresses to
   raw keys.
5. Behind all of it, `loadBundled` strings shipped in the game are the last
   resort.

If a `304` arrives with no cache behind it, the stored `ETag` is cleared so the
next sync is a full fetch — otherwise it would `304` forever against nothing.

## The request

```
GET {apiUrl}/api/v1/translations/sync?locale=es
X-API-Key: your-key
If-None-Match: W/"..."      (once an ETag is known)
```
