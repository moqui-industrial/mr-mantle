# Media libraries

How `mantle.media` keeps its catalog in step with the storage: libraries and the folders they are connected to, scans, moved
files, the work on new files, and what is done with items. The access rule is in `service/mantle/media/MediaAccess.js`; the
design is mr-home's `plan/design-media.md`.

## Libraries and sources

`MediaLibraryServices` makes, changes, closes and opens libraries, and connects folders to them. Each service asks its
caller's right itself, whatever the authorization and the row filters.

| To do this | A person needs |
| --- | --- |
| Make a library of their own | To be signed in; one with files is in My files, which an account from outside (`ec.user.isOutsideAccount`) has not |
| Make one of a household | `MEDIA_LIBRARY_ADD` there; they get an `MshManage` share |
| Offer a folder of a disk of the server (`diskRoot`), or of a drive, to a household | To run the server (`ADMIN`, or `ADMIN_OVERVIEW_VIEW`), and for a drive to manage it |
| End an offer | To run the server, and for one of a person's drive to manage that drive |
| Connect an offered folder | To manage the library, and `MEDIA_SOURCE_USE` in its household |
| Connect a folder of a drive | To manage the library and the folder, since the library's shares then open its files |
| Look for changes | To add to the library |
| End a share | To manage the library, to have made the share, or to be the person it names; the last that lets somebody of a household manage its library stays |
| Remove, trash, move, join, separate | To manage the library, or to have added the item and still add to the library. An account from outside moves nothing into a folder of a drive that such an account owns |
| Correct a title, a description, a date | To manage the library, or to have added the item and still add to the library |
| Add photos and videos from a page | To add to the library, one for photos or for everything with a folder that takes files |
| Delete for good, Problems | To manage the library |

A folder of a `disk-root` is offered by a drive that `offer#MediaSource` makes for that folder. It has no owner and no members, so nobody has it in
Files, and every operator may end the offer. No offer is made of a folder that is in or around a drive with an owner or members, unless who offers
it manages that drive (`FOLDER_OF_SOMEBODY`), and `get#StorageFolders` does not list into one; places are compared where they are on the disk, links
followed (`ec.resource.isDiskWithin`). When such a drive is made after the offer, the offer counts no more, and its sources are not available, until that
drive is gone or has neither owner nor members. `start#MediaScans` sees that within a minute (`MediaSourceOffer.stoppedDate`) and tells who made the
offer (`MediaOfferStopped`) and who manages a library with a folder by it (`MediaFolderStopped`), who learns of no drive.

No two sources in use have a file in common, on whatever drive. `remove#MediaSource` and `close#MediaLibrary` touch no file and keep
the rows for 30 days: connecting the same folder again, or `reopen#MediaLibrary`, brings the items back as they were. A source whose offer ended, or
whose connector has the folder no more, keeps it from nobody: connecting the folder disconnects that source, and the same library has it back as it was.
Where only a part of that folder was connected, its `statusMessage` says until when connecting the rest brings the other items back.

What a page shows comes from read services, which say no more than their caller may know:

| Service | For |
| --- | --- |
| `get#MediaLibraries`, `get#MediaLibrary` | Who has the library. Its folders and counts of files are for who adds to it, who can see it for who manages it |
| `get#MediaProblems`, `find#LibraryFiles` | Who manages the library: what waits for an answer, and a file to answer with |
| `get#MediaTimeline`, `get#MediaTimelineItems`, `get#MediaTimelinePlace`, `get#MediaTimelineChoices`, `get#MediaHighlights`, `get#MediaItem`, `get#MediaItemList` | Everybody, of the photos and videos that they see ([Photos by month](#photos-by-month)) |
| `get#MediaUploadLibraries` | Everybody, of the libraries that they add to |
| `get#MediaRemoved` | Who adds to the library: what was taken out and the files in the trash, for who does not manage it those that they added |
| `get#StorageFolders`, `get#MediaStorage` | Who runs the server: folders to offer, never those in an offered one, and the offers with counts of files and bytes, no library and no title |
| `get#OfferedFolders`, `check#MediaFolder` | Who would connect a folder: what is in an offer, and whether `add#MediaSource` would take it |

## People who come and go

`MediaPeople.js` follows the household's people, called by `party/HouseholdThings.js` in the transaction of the change.

| When | What happens |
| --- | --- |
| A guest is invited to a library or an album (`library:<id>`, `collection:<id>` of `find#InvitationThings`) | Who invites manages it and has `MEDIA_SHARE_OUTSIDE`, asked again as the guest comes in. The guest gets an `MshView` share without the original and without places |
| A place ends, or a member becomes a guest | The household's libraries give the account nothing more, also by a share of one item, and the items it shared one by one are shared no more |
| Somebody leaves altogether | The shares of their own libraries and albums with the whole household end, and what its people shared with them by name, but between two who have another place together. What they shared by name with one person stays, as in Files (`HouseholdOutsideServices.find#NamedShares` lists it, with their own albums of any household and what others shared of their libraries; `end#NamedShare` ends it). An album of the household that was shared with them by name ends in any case. Their albums of the household lose its `organizationPartyId`, so they and whom they shared them with by name have them in any household or none. Of a member who becomes a guest they stay, with their shares |
| They put items into albums of others | An item of the household's libraries is there in the name of the album's owner from now, if both may add to its library; else it leaves the album, and so does an item of another library in an album of the household |
| They connected a folder to a library of the household | Of the household's own drive it stays, and stands on the right of whose the drive is now. An offered folder and a drive that Media made stay. Any other is disconnected |
| No member manages a library any more | The first who organizes the household does, and is told (`MediaLibraryManager`). A child who may manage it keeps that and does not count. The last member's share with no end neither ends, nor is lowered or given an end by hand (`LAST_MANAGER`); for one that ran out and an account that was closed `clean_MediaCatalog_daily` looks each night |

A folder that went with somebody keeps its rows for 30 days, as any that is disconnected. Who manages the library is told so (`MediaSourceProblem`, and the source's
`statusMessage`, which `get#MediaLibrary` answers with the name and the day, in the reader's language). A notice has ids and no names. Copies of its files that a scan finds in another folder of the library by then take the items back, with their albums, shares and everybody's
places. Before they leave, a person is answered their folders by `MediaPeopleServices.find#LeavingFolders`, and `copy#LeavingFolder` leaves copies: up to 500 files
or 2 GB, as somebody waits, and as much as the drive has room for. It commits each item, so it is called in no transaction, and called again after a failure it goes on with the rest.
`find#LeavingAlbums` answers the albums that the household as a whole is shown; `copy#LeavingAlbum` makes a copy of one that belongs to an organizer, with only the items of the household's libraries, to be seen
without the originals or places. The organizer is one who may add to all of these libraries, else the one who can show the household most of the items, and both services count and copy these alone. No file is ever moved or deleted by any of this.

A child's library follows the account: into another household, and when they are a member and no child any more. Every share is read anew with each request,
so an end counts for the next one. An answer that is being sent goes on to its end.

## A scan

`scan#MediaSource` compares a source's folder with its `MediaFile` rows and never writes to the storage.

1. It walks the folder with `ec.resource.walkChanges`, 500 files a transaction, with the place kept in `MediaSource.scanCursor`. A scan
   that was cut off goes on there. On git it goes by the commits since `scannedVersionName`, which stays behind while a file could not
   be kept, or over 200 could not be read. A name that cannot be read holds nothing up.
2. After the walk, new files with the content of a file that is gone take that one's row, so the item, its collections and
   everybody's place in it stay (`MediaMoves.js`). Content is the storage's hash, else `quickTag`. A file on a disk whose tag alone is another (a rename, new rights, a backup or a restore change it) has its new tag from the scan, and nothing of it is read or made again. FAT, and FUSE and SMB on
   Linux, keep no mark of a file, so a tag there says no more than its size and time, and files that share both may swap their names
   unseen. A scan reads the ends (`quickTag`) of those alone and gives each its place. **Until then a share there may show the other
   one.** With several candidates
   nobody guesses: the file waits as `MwsUnclear` for `settle#MediaFile`.
3. A file is `MfilMissing` only when the walk ended, nothing at its path or above it could not be read, the storage answers
   that nothing is there, and on a disk a file that the walk saw is there after that.
4. The rest becomes items (`MediaGrouping.js`).

A file of other content at the path of one that is missing, in the trash or left out is another file, as cameras use their names again.

Other content at the path of an item's file may be an edit, or files that were renamed. Until the walk ended the new content is a row of its
own, and the known file keeps its tags and gives up the place (its `pathHash` is not that of its `path`), so nobody gets the new content
by a share of the old item. Then files that moved, also in a row or in a circle, have their place. Content that no other file of the
library has is an edit: the item keeps the file, and its details are read again. Content of another known file leaves the item missing.

A photo or video of a photo or mixed library that others are shown, by a share of the item or by a collection, is not guessed when a scan
finds the change. The new file is an edit when it was taken at the same second as the camera said of the item, and nobody corrected the
date. Else it waits as `MwsUnclear` in no item, with the known file in `insteadOfFileId`, and the known one is missing, so the share shows
neither. `get#MediaProblems` lists it with `isReplaced` and a message. `settle#MediaFile` answers one, or many at once with
`shownList` and `isSame`: the same photo, edited, which keeps its shares and albums, or a new one. A scan reads the time of 50 such
files at the most, and `drain_MediaWork_frequent` that of the rest, which wait meanwhile and are not listed yet. A change by Files or
WebDAV is an edit at once, as they tell of a deletion. A song that its tags put into an album that others are shown waits in the same list
(`isForAlbum`, [below](#music)).

An answer is about what a person was shown. A page sends `shownList`, the `mediaFileId`, `contentTag` and `statusId` of each file it showed, to
`settle#MediaFile`, `keep#MediaProblems`, `remove#MediaItem` and `trash#MediaOriginal`. Of an answer for many, those that changed since stay asked
(`changedCount`); one about a single thing is refused (`FILE_THERE`, `FILE_CHANGED`). Of files that are the same, `trash#MediaOriginal` takes the one that
stays as `keptFile`, and refuses unless that one is there with the same content (`COPY_GONE`, `OTHER_CONTENT`).
`restore#MediaOriginal` and `delete#MediaOriginal` take the `trashIdList` of a row of `get#MediaRemoved`, and refuse when other files of the item are in the
trash since (`TRASH_CHANGED`).

A folder that is disconnected keeps its files in the trash until their own day. They can be put back or deleted once the folder is connected again.

A scan marks nothing missing before it read the source's folder anew in that run, also one that goes on after a break and one of a drive in git: a folder that
reads as empty takes somebody's word (`confirm#EmptySource`), and one that cannot be read is `MsoUnavailable` until the next scan.

A source on a disk of the server is due again when the server starts (`ask#DiskScans`), and after `scanEveryMinutes`.
`run#MediaScan` does one source, and the next that is due starts as it ends, so that many folders do not wait a minute for each other.

A folder that cannot be read, or that is empty while the catalog has files in it, makes the source `MsoUnavailable` and marks
nothing. `confirm#EmptySource` says that it is empty indeed, for the next scan alone. A folder in the source that is there and empty on a
`disk://` drive may be where another disk is mounted: its files stay present and `get#MediaProblems` lists it, until the files are back
or `confirm#EmptySource` with its `path` says so. A folder that is gone altogether was deleted. The files of a disk whose empty
mount point has something else in it do count as deleted, so give such a disk a `disk-root` and a source of its own.

What Files, WebDAV, SFTP and pushes do is known at once and not at the next scan: `service/Media.secas.xml` and
`service/Media.gitecas.xml` note the change, and `MediaChanges.js` follows it after the commit. Code that writes into a drive
past `FileServices` calls `index#DriveFiles` after that, as they do, or the file waits for the daily scan.

## Photos by month

`service/mantle/media/MediaTimeline.js` answers what a page of photos asks: the photos and videos of every library, album and share that the
user has, or of one library or collection, the favorites, one kind, one year, or what one person added. Films (`MlkVideos`), closed libraries and removed
items are not in it. Who sees what is one condition of the find (`MediaScope.condition`), with no list of ids and no check for each item, so
a month of 100,000 photos costs what one of 1,000 does.

- `get#MediaTimeline`: the months, newest first, `{groupId: "2026-07", itemCount, version}`, and `none` for what has no day. A `version` is
  another one after any change of an item of the month and after a change of what the user has, so a page reads again only the months that
  changed. Favorites change it only where favorites are what is asked for.
- `get#MediaTimelineItems`: some items of a month by their place in it, in one order, by `takenDay`, `takenLocal` and `mediaItemId`, newest
  first. Each file is `{mediaFileId, revision}` for `/apps/mediaFile`, the `revision` from `revisionOf` of `MediaBytes.js`; `originalFile`
  only where the user may have the original.
- `get#MediaTimelineChoices`: by what the list may be narrowed. By a library or an album that is not the user's nothing is found. Who added an item is told, and asked for by `addedByUserId`, of the
  libraries that the user has alone: who sees one shared photo does not learn whose it is by it.
- `get#MediaTimelinePlace`: where one item is in that list, for a page that opens at it.

`MediaEditing.js` has one item with its details, and what is done with up to 1000 at once: `set#MediaItemUser` for the user's own favorites (no list tells an agent that works for them which those are)
and `update#MediaItem`, which writes the catalog and never the file. What a person corrects is held (`heldFields`); `fileFieldList` gives a
field back to the file, which is read again after the commit, or by the job where they are many. All items are changed or none.

What a change answers as `undoList`, given back as `backList`, takes it back: of `update#MediaItem` to itself, of `remove#MediaItem` to
`restore#MediaItem`, and of `trash#MediaOriginal` to `restore#MediaOriginal`. It says what each item was made by that change. One that
is another now, as somebody corrected or removed it since, stays, and `leftCount` counts those. A list row has a `shownList` for who may
change the item, which `remove#MediaItem` and `trash#MediaOriginal` take, so that a page shown before a change takes nothing else away.

A clock's time of an instant is told by the zone of the person who adds a file from a page (kept in `MediaFile.clockZone`), else that of
the library's owner or household, else the server's (`MediaTimes.js`). It stays when the same instant is read again. A video that says the instant and no zone has its day so
too, and `get#MediaItem` answers `isZoneAssumed`.

A page adds photos with the framework's uploads ([Uploads](https://github.com/moqui/mr-moqui/blob/master/docs/data/Uploads.md)), whose
`start#Upload` names `target#MediaUpload` and `written#MediaUpload` (`MediaUploads.js`) and the target `{mediaLibraryId}`. A file goes to
the library's `uploadSourceId`, or its first folder that takes files, in a folder by year and month: the date in its name, else the time of
the person's own file. Both services find the library again when the last part is there; that request names no household, so all of the
person's are looked in. `written#MediaUpload` answers `same`, an item of that library with the same content, `isRemoved` for one that was
taken out, and leaves both. `settle#MediaCopies` puts the new one in the trash when the person says so, after it put a removed one back.

## Music

`service/mantle/media/MediaMusic.js` answers what a page of music asks: the albums, songs, artists and genres of every library, album of music and
share that the user has. As with photos, who sees what is one condition of each find, and a count is of what that find has. Audiobooks are
books and not in it. A song that was shared alone says nothing of its album.

**Which songs are one album** (`MediaAlbums.js` `placeTrack`): those of one library whose tags have the same album and album artist, in whatever
folders. The number of a disc in the title of an album ("Blue (Disc 2)", "Blue CD2") is its disc and no part of the title; other words in brackets are
("Blue (Live)" is another album). Songs of a compilation, and songs of one folder with one album and several artists, are one album too, whose artist
is *Various artists* where the tags say compilation, else nobody. Without an album in its tags a song is placed by its folders and its name:
`Artist/Album/01 - Title.ext`, with a folder for each disc where there is one. "Kay feat. Bo" is on the albums of Kay. The cover is a picture in the
album's folder (`cover`, `folder`, `front`), else the one in a song's file. An album whose songs name no album artist has their artist once all agree. Two artists' albums of one title in one folder, with no album artist in their tags, are one album as those of a
compilation are: a person gives the songs their album artist.

**When files say another album** their songs stay where they are and wait (`MwsAlbum`) until the scan has ended and every changed file of the library is
read. Then `settleSongs` decides for all of them which album has which title, before one is moved: the album that most of a title's songs were in, and that
keeps none under its old title, is that album still, renamed, with its shares, favorites and cover. So two albums that change titles with each other
each keep what is theirs. A scan never puts a song into an album that others are shown, by a share or a collection, unless it was in it: the file waits with an empty
`nextWorkDate`, and who manages the library answers `settle#MediaFile` with `isSame`: it belongs there, or it is on an album of that title that
they are not shown. Where a guest has the album the first takes `MEDIA_SHARE_OUTSIDE`, as adding to a playlist does, and `keptText` says who may answer. Once nobody else is
shown the album any more, the song comes into it by itself.

- `find#MusicAlbums`, `find#MusicTracks`, `find#MusicArtists`, `get#MusicChoices`: lists by library, artist, genre, favorites and words. An
  artist is a name, kept for each library and shown once; `artist` is the id of any of them.
- `get#MusicAlbum`, `get#MusicTrackList`, `get#MusicArtist`: one album with its songs, some songs, and a name.
- `get#MusicQueue`: what a player is given, 1000 songs at the most, in the order of a list or mixed. `get#MusicSource` says where a song's file
  is, before each play, as who plays it. With `isUnplayed`, for a browser that does not play the file, it is the address of a copy that plays,
  which `make#PlayableCopy` begins when it is asked for (`open#MediaFile` with `playable`); without the media helper there is none.
- `update#MusicItems` (`MediaSongs.js`) corrects songs or albums, 1000 at the most, as `update#MediaItem` does photos: what a person says is held,
  the files are not changed, `fileFieldList` gives a field back to the file, and `undoList` taken back changes only what is still as it was left.
  Another `albumTitle` moves songs into the album of that name, made where there is none. An album that is left without songs is kept for a day, removed
  (`emptiedDate`), so that the undo has it back with its shares, cover and favorites; `clean#MediaCatalog` then
  removes it. Into an album that a guest has, who may share with guests puts songs, as into a playlist, and
  `get#SharedAlbums` names those that the user may not add to. An undo puts a song back where it was (`leftAlbumId`)
  without that, while nobody has the album who had it not then.

A **playlist** is a `MediaCollection` of the type `MctPlaylist`, made, changed, shared, deleted and had back as the others are ([below](#albums-and-other-collections)).
To add a song to a shared playlist shares the song: who has the playlist hears it while who added it contributes to its library, and else only who sees it anyway.
Its count is of the songs that the asker sees. `MediaPlaylists.js` (`MediaPlaylistServices.xml`) has what playlists alone need:

- `get#MediaPlaylists`, `get#MediaPlaylist` and `get#PlaylistQueue`: playlists as songs, with their length, covers and `readers`.
- `add#PlaylistItems` is `add#CollectionItems` with albums opened into their songs. A playlist has the order that a person gives it and no other.
- `export#MediaPlaylist` writes M3U8, with a file's path in its library for who contributes to that library, else `Artist/Album/1-01 Title.ext`.
- `import#MediaPlaylist` finds the lines of an M3U among the songs that the user sees and opens no path of the file. A song is a line's when the line names its artist
  and title, or its title alone with its length or the name of its file; of a line that is only a path, when three names of it are or the whole path in the
  library, and so for a line whose words find nothing, when its length or the title before the artist agrees. One that has less in common, as the name of its file and its length, is not added and answered as `perhapsList`, for the person to say. What was not found is answered as the
  file has it, whatever the reason.

## Audiobooks

`service/mantle/media/MediaAudiobooks.js` (`MediaAudiobookServices.xml`). An audiobook is the edition `MetAudiobook` of a book: an `.m4b`, or in a library of books any sound file with those of its folder and title. Its files are its parts, in the order of the disc and track that their tags say where all have one (`MediaFile.trackOrder`), else of their names, as a person counts. A part that is added takes its place there.

- `find#MediaAudiobooks`: those that the user has, by library, favorites and words in the title or the name of who wrote or reads it, by the one condition of the find as music.
- `open#MediaAudiobook`: one with all that a player needs before it loads a file: its parts with where each begins in the whole, its chapters, and the user's place. The chapters are those of the files, else the parts, else none.
- **Lengths.** What a file says of its length in its header is taken as it is scanned. When the book is opened the media helper measures the parts, once for each content, for three seconds at the most each time. `isMeasured` is false while some lengths are those of the headers, as always without a helper. An MP3 that
  has no count of its frames and another bit rate in each part of it has only a guess in the header; the helper counts the frames, as it does where the header counts less than the file has (two files put together), and answers `isUncounted`. It counts for two seconds at the most: a file that takes longer stays unmeasured. Browsers guess as the header does: Chrome goes to a place some way off, and Firefox may end the part and go on with the next one. So of such a part
  the copy plays (`open#MediaFile` with `playable`), which has the count. Without a helper it plays as it is, and its lengths are guesses.
- **A place** is a time in one file. `structureTag` is of the parts in their order and their content, not of their lengths. When it is another than that of the place, `place.isChanged` is true: the part is looked for, and where it is gone `isFound` is false and only `fraction` says how far the person was. Their old place stays until they move. A place past the length of its part has that measured first, before the others; when it is past it still, it is answered as it is, with `isChanged`.
- **Marks.** A bookmark is at a time in one file. `find#MediaBookmarks` and `export#MediaRecord` answer with it `wholeMs`, its time in all of the book, and `chapterNum` and `chapterTitle`, by `timesIn`. `isCopy` of a part says that the copy plays.
- **Music stays music.** In a library of music or of everything an album may be a book by its genre (Audiobook, Hörbuch, Spoken Word and the like) or because its songs are 20 minutes and more on the average. `find#PossibleAudiobooks` lists them for who manages the library (their count is `audiobookCount` of its problems) and `settle#PossibleAudiobooks` answers: music, which is not asked again, or a book.
- **"It is a book" and "It is music"** (`MediaAudiobookTurns.js`). The same service turns an album into a book, or a book that was taken for one into an album. The item stays, with its shares, favorites and cover. The songs of an album become the parts and leave the playlists
  that they are in, a book that is music leaves its bookshelves, and `count#AudiobookChanges` says before how many, with those of other people, whose they are is not said. For a day `restore#PossibleAudiobooks`, or the other answer, has all as it was: the songs are kept as an
  album without songs is (`emptiedDate`), and `MediaItemFormer` has the rest. What somebody corrected meanwhile stays, and in a playlist that is another since the songs are at its end (`atEndCount`, `changedPlaylistCount`). What was taken back can be said again within the day with the same songs (`isUndone`). `MediaItemFormer` is by the edition that is the audiobook, so all of this holds when the book was joined with one to read (which keeps the item that was music, unless the other alone is shared) or parted from it: `restore` takes the joins since back first (`partedCount`), and `backCount` says how many can still be given back. After the day the bookmarks and notes in a book that is music go for good; `count#AudiobookChanges` says how many other people have some (`markedPeopleCount`) and whether the user has (`hasOwnMarks`), and of an album how many shares of single songs will show nothing (`songShareCount`). After the day songs are made anew from the parts. A song that is added later, with the folder and the title of the book, is a part of it. The order is that of the songs, and stays when a person had corrected their numbers. A book that is there to be read too is refused (`OTHER_EDITIONS`): its editions are parted first. `managedLibraryId` of `get#MusicAlbum` and `musicLibraryId` of `get#Book` say to who manages the library that a page may offer the answer.

## Films, series and home videos

`MediaVideoServices.xml` (`MediaVideos.js`, `MediaVideoEditing.js`) answers what a page of videos asks, by the condition of who sees what in each find, as with music. A video of a
library of videos is a **film**, one with a series an **episode**, and any other, or one whose name is a day, a **home** video.

**What names say** (`MediaFilmNames.js`): the title and year of `Heat (1995) 1080p.mkv` or `Heat.1995.1080p.mkv`, and the series, season and number of `Lost/Season 1/02 - Title.mkv`,
`Lost.S01E02E03.Title.mkv` or `Lost 1x02.avi`. Season 0 has the specials. In a mixed library only a name with a season and a number is an episode. The tags of the file correct the names, and a person both.
A year without parentheses at the very end is part of the title, as in `Wonder Woman 1984.mkv`, unless another year comes before it (`Blade Runner 2049 2017.mkv` is of 2017) or the folder has it too
(`Heat (1995)/Heat 1995.mkv`). A file that is renamed or moved is called as its name says then, but for what a person corrected (`MediaGrouping.js` `nameAgain`).

**Versions.** Files of one title and year, or without a year of one title in one folder, are one film: the first is its `MetOriginal`, the others `MetAlternate` with a name as "2160p HDR". Another cut, a part
and an extra are films of their own. So is a version that turns out to be over 2 percent longer or shorter, as a place in one is none in the other. A film that others are shown takes no version by itself,
nor does one of which a person corrected the title, the year or the series, or one whose main file has another name by now. Who manages the library parts a version into a video of its own (`separate#MediaEdition`), and joins it
again (`join#MediaEditions`, with `holds` false to take a parting back).
A person has one place in a film, whichever version plays (`mediaItemId` of the services of [places](#a-persons-place)). When the file of the main version is gone for good, another version takes its place,
and has the subtitles that lie beside it.

**Subtitles** are files beside a film (`Heat.en.srt`, `Heat.en.forced.srt`), or in a folder `Subs` there, and those inside it. `open#MediaFile` answers either as WebVTT in `text`: a file with `subtitles`, one inside with the
film's id and `track`. A film's chapters come from the file, and `chapter` is the picture of one. Each is asked of `MediaAccess.js` as the film itself is.

- `find#Videos`, `find#VideoSeries`, `get#VideoChoices`, `get#VideoSeries`, `get#Video`: lists, a series by its seasons with the episode that the person goes on with, and one video with all of its parts. A series is made of the
  episodes that the asker sees, and says nothing of others.
- `get#VideoForAssist`: the file of a video that somebody shows to Assist, and its subtitles, for the framework's document reader. Only from a library of their own or
  of a household whose member they are, that gives them the original; `get#Video` says so as `mayAssist`. Nothing goes to a model through a share. The framework's `transcribe#File` asks the same
  of a video whose words are to be written down (`mediaItemId`).
- `get#VideoSource`: what a player is told before each play. It names every version with its picture, sound and size, as only the browser knows which it plays.
- `open#MediaFile` with `playable` makes a **copy that plays** of one, a WebM or an MP4, and `keeps` (`video`, `audio`) says what the browser plays as it is, which then is not made anew. The copy is made once for all who ask, of the
  file without its metadata, or of the file itself for who sees its place where there is no such copy. Until it is
  there the answer is `isBusy`, with `fraction`, or `isWaiting` while others are made before it. It is broken off when nobody asks any more ([Media helper](https://github.com/moqui/mr-moqui/blob/master/docs/interfaces/Media-Helper.md)), and thrown away 30 days after its last use.
- `keep#VideoVersion`, for who manages the library, writes that copy beside the original as `<name> web.mp4` or `web.webm`, a version of the film. It takes a source that Media may write to, and
  refuses one that a version is already (`KEPT_ALREADY`).
- `update#Videos` corrects title, year, series, season and number, with `undoList`, as `update#MusicItems` does songs.

## A person's place

`MediaProgressServices.xml` (`MediaProgress.js`, `MediaBookmarks.js`) keeps where somebody is in a video, a book or an audiobook, and what they marked there. Photos, songs and
albums have no place. Each service is for the current user's rows alone, whoever manages the library or the household, and an agent that works for them is
told nothing. No change of these rows is in the audit log.

- `save#MediaProgress` keeps a place: `{cfi, memberPath}` in an EPUB, `{page, top}` in a PDF, `offsetMs` in a file of a video or an audiobook. A device sends a key that it made for
  itself, the `baseRevision` that it last read or wrote, and `savedAt` by its own clock.

  | The place that is there | Answer |
  | --- | --- |
  | has the `baseRevision`, or there is none | `isTaken`, with the next `revision` |
  | was written by the same device | `isTaken`; but one sent twice (the same `savedAt`), or that waited and is earlier than the last, changes nothing. One made just now with an earlier time, as after a clock was set right, is as of another device |
  | was written by another device since | Not taken. It is kept as this device's place, and `place` is the one that is there. `isAsked` when the person moved there just now (`isMoved`, and not `isLate`): to stay they save again with the `revision` that was answered |

  Which one is further on, or later by a clock, is never asked. A post that waited (`isLate`) brings back no place that the person
  forgot meanwhile. The first `revision` of a place is the server's time in milliseconds, so one of before the forgetting is told by it. Where there is no place the answered `revision` is that
  time below zero, which the device sends back: a first place that waited, from a page of before the person last forgot any place (the time alone is kept, as their preference
  `mantle.media.forgottenAt`), is not taken, whatever the device's clock says. An error of a write is logged without the person and the edition.
- `get#MediaProgress` and `get#MediaProgressList` answer places, and `open#MediaProgress` one for a page that opens the edition. `offer#DevicePlace` answers the last place of another device that was not taken, once.
- `find#MediaToContinue`: what was begun and not finished, the last first, with the rule of who sees what in the find.
- A video is finished in its last 5 percent, an audiobook at the end of its last part, and a book with `isEnd` or by hand (`finish#MediaProgress`). It stays so until
  `restart#MediaProgress`. `forget#MediaProgress` removes one place.
- `find#MediaBookmarks`, `save#MediaBookmark`, `remove#MediaBookmark`: bookmarks, highlights (`color`) and notes. A new one has the device's own `clientRef` and is one however
  often it is sent. A change says what the device knew the note and the color as (`wasList`): when they were changed elsewhere since, nothing is replaced and `isChangedElsewhere` says so, and the device
  keeps its own as another bookmark. One that was taken away can come back for a day.
- `clear#MediaHistory` forgets every place, what was finished, and how often and when something was opened. Favorites, ratings, bookmarks and notes stay.
  `export#MediaRecord` answers all of it as data for its person. HOME makes the file of a person's bookmarks and notes in books of it.

Who sees an item no more keeps these rows, and is told no title, place or text of it by any of the services. With access again all is as it was. Files that are deleted for
good, or whose folder is disconnected for a month, take them along, but for the place: `MediaProgressKept` has it for a year (`MediaKeptPlaces.js`), by the person and
a digest of the edition's identifier or, with none, of the content of the file (`quickTag`), never of a title. It has no name, words, path or id of what is gone. When the same is
added again and the person, who must see it, opens it, `open#MediaProgress` makes it their place there; a scan does nothing about it, and `find#MediaToContinue` has it from then on.
`forget#MediaProgress` and `clear#MediaHistory` remove it at once, and `clean#MediaCatalog` after the year. Bookmarks are not kept so: they are many to an edition, and
their quotes and notes say what it was.

## Albums and other collections

`MediaCollections.js` (`MediaCollectionServices.xml`) keeps albums (`MctAlbum`, photos and videos), playlists (`MctPlaylist`, songs, one
as often as wanted) and bookshelves (`MctBookshelf`). A collection is its owner's, in the household that it was made in, or in none. A
guest makes none.

| Who has it by | They |
| --- | --- |
| `MshView` | see it, and in it what the person who put it there may share, or what they see anyway |
| `MshContribute` | also add what they see, and take out what they added |
| `MshManage` | also name it, order it, choose the cover, take out anything and share it |
| being its owner | also delete it |

- `create#`, `update#`, `get#MediaCollection` and `get#MediaCollections`: with the count, the days and the cover of what the asker sees of
  it, and `readers` for who adds to it, `{withHousehold, personList, hasOthers, hasGuest}`, so that a page says who will see what is added.
- `add#CollectionItems`, `remove#`, `restore#` and `move#`: 1000 at once. An add where a guest has the collection asks for
  `MEDIA_SHARE_OUTSIDE`, and so does a guest's where others have it; `unsharedCount` tells of items that are not the person's to show
  others. One that is there already by somebody who may not show it is from then on by who adds it again and may (`nowSharedCount`). Who does
  not manage the collection takes out what is theirs, and the rest is counted (`leftCount`). A removal is undone by its `removalId`: the
  server keeps for a day in whose name each item was there, as that name decides who sees it, and no page sends one. `move#CollectionItems`
  answers an `undoList` that leaves what was moved since.
- `delete#MediaCollection` closes it to everybody for 30 days, in which `get#DeletedCollections` names it to its owner and
  `restore#MediaCollection` has it back with its shares. `clean#MediaCatalog` then removes it. The items are never touched.

## Sharing, and its notice

`get#MediaShareChoices` answers with whom a library, a collection or an item may be shared here, `get#MediaAudience` who sees it and by
what, and `share#Media` and `end#MediaShare` do it. A share of a collection gives files and places only of items whose library the sharer may
add to: the `content` of the choices and `makerCount` of each share say of how many.

Three rules of a guest are in `MediaAccess.js`, asked by the grant of an item and by the find (`MediaScope.js`) alike, as something is read, so
that a permission given or taken, or an app turned on, counts at once:

- **What others put into a collection** (`hiddenBy`). Who does not live in the household of the collection sees by it only what is there of
  somebody who may share outside that household (`MEDIA_SHARE_OUTSIDE`), and nothing of the personal library of somebody who may not. So a
  child's photos stay hidden from the guests of others. What an adult puts there from the household's library is the adult's to show,
  whoever uploaded it. A collection of no household is held to the households that its owner lives in: who lives in one of them is no guest
  of it, and others see nothing where there is none. Who left and whose items stayed in the owner's name is kept in `givenByUserId`, and has
  the say still. The `content` of a guest in the choices has a `giverList` of whose items they see and a `hiddenList` of whose they do not;
  `hiddenCount` of `add#CollectionItems` counts what some guest who has it does not see.
- **The personal library of another, or one item of it** (`keptBy`). Who manages that library may share it, and who may add to it an item of
  it, and to somebody who lives in no household with its owner either opens only while the owner may share outside, as in a collection. `share#Media` refuses it (`OWNER_KEEPS`),
  the choices say why (`keptText`), and it is asked again as it is read. An item of the household's library is for who shares it to show, and
  what the owner shares themself is theirs.
- **A child with Media off at home** (`isHeldOff`): a child for whom the app is on in no household that they live in has nothing that
  another household shares with them as its guest, nor what somebody shares of their own who lives in no household with them, a guest of the
  child's household too (`takes`, the one place that decides it). What is shared where they live is there either way. Who shares is not
  told: the choices say only that it is a child whose own household decides (`isChildElsewhere`: a guest here, or anywhere the user does not
  live), and no notice goes to one for whom it does not open.

A household can trust others (`HouseholdServices.add#TrustedHousehold`; `Households.js` `trust()`), and both of a child's rules give way to one that a household
trusts where the child lives as a child. What somebody who lives there shares opens for a child with Media off, of their own in either household, and
of that household's things in its own (`takes`). A guest who lives there is shown what is the child's own (`isOwnOf`: their personal library, its items and their
albums), in a collection and by a share of another, and the child shares that with the guest without `MEDIA_SHARE_OUTSIDE` (`isTrustedBy`). What the child puts into an album from the household's
library, or from anybody else's, stays hidden from guests as without trust.

It is asked as something is read, so no share is changed as a trust is given or ended. For that a child's share with who does not live with them, or of a household's thing with
who does not live in it, opens only where the child may share outside, or by trust and of the child's own (`childGives`). An adult's share stands
when they lose the permission, and a child's does not.

A new share tells each person that it gives something to, but who shares, by the topic
`MediaShared`, whose message has ids and no name. While one of the same person's of the last hour is unread there is no other in that household. What is
added to an album later is told to nobody.

## Books

`service/mantle/media/MediaBooks.js` (`MediaBookServices.xml`) answers what a page of books asks, by the one condition of each find as music does: books, authors and series of all that the user has,
one book with its editions, and books by their ids. An item is a book, and an **edition** is one form of it: an EPUB, a PDF or an audiobook, each with its own file, language and place.

**What is known of a book** (`MediaBookDetails.js`) is read from its files: an EPUB's title, authors, series and number, language, ISBN, publisher, year, subjects and words about it (as plain text), and of a PDF
its title, author, language and pages, by the browser that prints for this server (up to 25 MB). What an EPUB says goes before what a PDF says, whose title is taken only where there is no EPUB and it looks like
one. Else the names of the file and its folders say it (`Author/Title.epub`, `Author - Title.pdf`). A PDF that no browser can read here keeps the title by its name, and is asked for again by `clean#MediaCatalog`. The cover is a picture beside the
file, else the one in the EPUB, else the first page of the PDF, drawn by `get#DerivedPicture` as the pictures of photos are.

**Which files are one book**: those of one folder with one title, unless they name different authors. As with the versions of a film, a new file joins only while the book's own file still has that name and nobody corrected which book it is (title, authors, series or year) or said what belongs to it.
Nothing else is joined by itself, nor is a file ever put into a book that others are shown. Two books of one title and
first author in different folders are asked about (`get#MediaProblems` `bookList`); `settle#MediaBooks` answers for pairs of them that they are the same, which joins them, or two books, which is kept. The first of two that are joined keeps its series, authors and title, and has of the other what it says nothing of itself; the editions
that came keep what both books were (`joinedText`, `MediaBookJoins.js`), so `separate#MediaEdition` has each as it was, but for corrections since the join, and with `isUndo` it takes the join back whole. Each is then again of the person who added it, films and photos too. Stars and favorites stay with the first. To join what a guest has takes
`MEDIA_SHARE_OUTSIDE`, for photos and videos too.

- `update#BookItems` corrects books, 1000 at the most, as `update#MusicItems` does songs, with `fileFieldList`, `undoList` and `backList`. The files are not changed.
- `read#BookPackage`, `get#BookMember` and `search#Book` give the parts of an EPUB that a reader needs, cleaned ([Books](https://github.com/moqui/mr-moqui/blob/master/docs/interfaces/Books.md)), for the revision that the page has; another one is
  answered `changed`. A PDF is read by ranges of `open#MediaFile`. Who may not save a file has no whole EPUB or PDF from any of them, and of a PDF parts of 4 MB at the most.
- `rate#Book` keeps the stars that a person gives a book. They are the person's alone, as their place, bookmarks and finished books are ([A person's place](#a-persons-place)): there is no average and no count.

A **shelf** is a `MediaCollection` of the type `MctBookshelf`, with books alone, in the order that a person gives it, by title or by when they were added. All else is as for albums.

## Search

`MediaSearchServices.search#Media` finds photos and videos by their title, words and tags, the albums they are in, a day, month or year,
and, in the libraries that the asker sees, by the library and who added them; and collections and libraries by their names. It asks the
catalog and no search index: the condition that says who sees an item (`MediaScope`) is a part of the find. An index would need a second
copy of that rule. The answer has no total, only `hasMore`. Music, films, series and books are found by the finds of their own pages, with
the same condition: HOME's search asks each for a few by title (`AlbumServices.xml` of mr-home).

## On a map

`MediaMap.js` has the services of the map adapter `homePhotos` ([Map adapters](MapAdapters.md)). `find#PhotoPlaces` counts many photos in
one square of 10 to 0.001 degrees, by the size of the area, as one point, and `get#PhotosInArea` lists those of a point, by the same
expression in the database, or of an area. Both
have in the find itself that the asker sees the item and may see its place.

## Work on files

`drain_MediaWork_frequent` reads the details of new and changed files (`read#ImageInfo`, `read#SoundInfo`, `probe#Media`) and then makes their pictures of
320 pixels, the newest first. It claims 20 files at a time by moving `nextWorkDate` ahead. A file that cannot be read is
`MwsUnreadable` and tried again after a day, a week and a month, then only when it changes. Files of a disk that is not there wait, and stop
no others. The tags, length and cover of the usual sound files are read without the media helper. Without it the names
of files and folders are all that is known of videos and of other sound, and those files wait for it.

Details come from what a person corrected (`MediaItem.heldFields`), then the file, then its name and folders. `takenDay` is the day where the
photo was taken, never shifted by a zone; `takenLocal` orders a day. What was joined or separated by hand has `editions` in
`heldFields`, and scans leave it. A video that is new together with the photo of its name is its motion, until its details say otherwise. One that
comes later is a video of its own, and joins the photo when it is known to last 10 seconds or less and nobody has marked, shared or
watched it. Nothing joins by its name a photo that others are shown, as two cameras use one name. An audiobook whose files all say
another title is that book still, with its shares and everybody's places.

| Job | Does |
| --- | --- |
| `scan_MediaSources_frequent` | Starts the scans that are due |
| `drain_MediaWork_frequent` | Details and pictures |
| `hash_MediaFiles_daily` | Reads files with one `quickTag` in a library whole, to know which are the same |
| `clean_MediaCatalog_daily` | Drops the items of folders disconnected 30 days ago. Gives a household's library that no member manages an organizer, and a library's drive its neutral name |

The limits are the attributes of `mantle/media-library` in `MoquiConf.xml`. Log lines have ids and counts, no path and no title.
