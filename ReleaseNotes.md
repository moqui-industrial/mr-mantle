# MR Mantle Release Notes

## Release 0.1.0 - Not Yet Released

MR Mantle 0.1.0 is the first release of Mantle Business Artifacts on MR Moqui, released with [MR Moqui
0.1.0](https://github.com/moqui/mr-moqui/blob/master/ReleaseNotes.md): the data model of mantle-udm and the service
library of mantle-usl, merged into one component with the history of both, their Groovy converted to JavaScript.

It is for you to customize, with no institution behind it and no assurance that it is fit or safe for your use ([Read
this first](https://github.com/moqui/mr-moqui#read-this-first)).

What this release includes is recorded in these files:

- [README.md](README.md): what Mantle is and [what is in it](README.md#what-is-in-it): the data model, the data files by
  load phase, the services, the integrations, and the reports and templates; and
  [coming from Moqui Java](README.md#coming-from-moqui-java)
- [docs/README.md](docs/README.md): the index of its guides, among them the accounting implementation, the
  payment, shipping and EDI integrations, and [Media libraries](docs/Media.md), the catalog of photos, music, videos, books and audiobooks
  on the storage of the framework
- [docs/Upstream-Fixes.md](docs/Upstream-Fixes.md): defects carried over from mantle-udm and mantle-usl that were fixed
  here, with what was changed
- [docs/Upgrading.md](docs/Upgrading.md): a database made by an earlier MR build, where an entity's key changed
- `entity/`, `service/` and `data/`: the data model, the services and the seed, install and demo data
- [AUTHORS.md](AUTHORS.md) and [LICENSE.md](LICENSE.md): the contributors' signatures, and CC0 1.0 with a Grant of
  Patent License

### Earlier Releases

MR Mantle restarts at 0.1.0. The releases of the Java projects it comes from, to 3.0.0, are in the release notes of
[mantle-usl](https://github.com/moqui/mantle-usl/blob/master/ReleaseNotes.txt) and
[mantle-udm](https://github.com/moqui/mantle-udm/blob/master/ReleaseNotes.txt).
