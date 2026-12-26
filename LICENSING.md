# Licensing

Copyright (C) 2026 NachtTheFerret

## The tool

The source code of Neithly Studio is public, but it is not open source: it is under the
[PolyForm Internal Use License 1.0.0](LICENSE), with the two permissions below. It comes without any
warranty. In short, and the licence prevails:

- you may use, study and modify it, for yourself or inside your company, for free;
- you may not distribute it, modified or not, sold or given away;
- you may not offer it to others as a service.

For anything else, ask first: open an [issue](https://github.com/neithly-com/neithly-studio/issues),
and wait for a written agreement.

### Two more permissions

The licensor also grants you, under the other terms of the licence:

1. **Personal use.** Use of the software by a person for their own needs, such as study, a hobby or a
   personal project, is use for a permitted purpose.
2. **Contributions.** You may publish a fork of this repository on GitHub, with your changes, only to
   propose them to this repository. The fork keeps this file and the licence, and gives nobody else
   a right to the software.

### Earlier versions

This licence applies to the versions published since 16 December 2026. An earlier version keeps the
licence that it was published with.

## The projects you make with it

They are yours. The files that the tool writes in your projects, and those it copies there from
[`packages/generator/base`](packages/generator/base), are under the
[BSD Zero Clause License](packages/generator/GENERATED-CODE-LICENSE) (`0BSD`): use them as you like,
sell them or hand them to your customers, under the licence you like, without naming anyone. The
licence of the tool does not reach your projects.

## The extensions you write

`@neithly-com/sdk`, the package an extension is written with
([`packages/extension-sdk`](packages/extension-sdk)), is under the
[MIT License](packages/extension-sdk/LICENSE), and so are the files that `neithly-studio extension init`
writes in your folder. Your extension is yours, under the licence you like. The rest of the tool,
the `neithly-studio` command included, keeps the licence above.

## Third parties

The libraries, fonts and programs the tool uses keep their own licences. The web console lists those
of its bundle in `licenses.md` and of its fonts in `font-licenses.txt`, and the Docker image keeps the licence files of its packages. The licences of Node, Valkey and
Caddy, and of the code compiled into Valkey and Caddy, are in `/app/licenses` of the image; the notice of Apache ECharts is served as `/notices.txt`.
The other programs of the image come from Debian, with their licences under `/usr/share/doc` and
their sources at [sources.debian.org](https://sources.debian.org).
