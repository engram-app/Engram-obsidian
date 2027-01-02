# Changelog

## [1.50.2](https://github.com/engram-app/Engram-obsidian/compare/1.50.1...1.50.2) (2027-01-02)


### Bug Fixes

* changing an emoji keeps it whole ([#989](https://github.com/engram-app/Engram-obsidian/issues/989)) ([e8d5db9](https://github.com/engram-app/Engram-obsidian/commit/e8d5db92246929393e37f636d8d15fa431eba769))
* edits survive quick type-changing renames ([#996](https://github.com/engram-app/Engram-obsidian/issues/996)) ([6389995](https://github.com/engram-app/Engram-obsidian/commit/63899955452a56d109a8073abb068a70d65fe13b))
* keep a delete made just before a drop ([#991](https://github.com/engram-app/Engram-obsidian/issues/991)) ([28f2958](https://github.com/engram-app/Engram-obsidian/commit/28f29583cd88f3fbb4d3d57b6faef44d62dcc3ef))
* late failed edits get all their retries ([#1008](https://github.com/engram-app/Engram-obsidian/issues/1008)) ([24f80e9](https://github.com/engram-app/Engram-obsidian/commit/24f80e9cc34c152309315b1ef080c325d14d640d))
* merge typing in a note closed before sync ([#1013](https://github.com/engram-app/Engram-obsidian/issues/1013)) ([6b45a32](https://github.com/engram-app/Engram-obsidian/commit/6b45a320e0a4183af3d3fcab39128565b6ac5eaa))
* quick renames keep a note's name and file ([#985](https://github.com/engram-app/Engram-obsidian/issues/985)) ([7fdc982](https://github.com/engram-app/Engram-obsidian/commit/7fdc98268449b70dbfece68973c0dc44bb618787))
* recognise the Personal plan ([#1000](https://github.com/engram-app/Engram-obsidian/issues/1000)) ([14923ad](https://github.com/engram-app/Engram-obsidian/commit/14923ad96327cd37ef35c5cc7479d364cea2d2e8))
* retry a write that failed mid folder rename ([#1006](https://github.com/engram-app/Engram-obsidian/issues/1006)) ([ea55cbb](https://github.com/engram-app/Engram-obsidian/commit/ea55cbbc870fbda4556a60a156baf48cdc2e2352))
* stop retrying a refused in-between name ([#1011](https://github.com/engram-app/Engram-obsidian/issues/1011)) ([a037134](https://github.com/engram-app/Engram-obsidian/commit/a037134e0e3b260c8df2f5854dfee3b093120471))

## [1.50.1](https://github.com/engram-app/Engram-obsidian/compare/1.50.0...1.50.1) (2027-01-01)


### Bug Fixes

* bump js-yaml for GHSA-2xrw-5p2q-h55j ([#969](https://github.com/engram-app/Engram-obsidian/issues/969)) ([ecac890](https://github.com/engram-app/Engram-obsidian/commit/ecac890a845b24df1d3ce9182e01171b1544a5d5))
* finish a file move after a restart ([#981](https://github.com/engram-app/Engram-obsidian/issues/981)) ([56a1b68](https://github.com/engram-app/Engram-obsidian/commit/56a1b68b98dab9420dc25c0e741c2e08ebe404e7))
* keep a save made while a note still opens ([#984](https://github.com/engram-app/Engram-obsidian/issues/984)) ([e61589f](https://github.com/engram-app/Engram-obsidian/commit/e61589f005fa4ab75ee35807dfe28c84f0615fc1))
* keep edits when a note moves or is deleted ([#979](https://github.com/engram-app/Engram-obsidian/issues/979)) ([9f01992](https://github.com/engram-app/Engram-obsidian/commit/9f0199283eec1eef65dc4fcfb1c3ab2197eb0f78))
* keep name and file after crossing renames ([#972](https://github.com/engram-app/Engram-obsidian/issues/972)) ([156f3dd](https://github.com/engram-app/Engram-obsidian/commit/156f3dd827e869430cbdfc043e6a9c562046385d))
* reopen a doc when its note changes type ([#976](https://github.com/engram-app/Engram-obsidian/issues/976)) ([e88d9bc](https://github.com/engram-app/Engram-obsidian/commit/e88d9bc5239a90a2601db7a6a2084a0ac179d75f))
* write the text a renamed note's file missed ([#973](https://github.com/engram-app/Engram-obsidian/issues/973)) ([747f38d](https://github.com/engram-app/Engram-obsidian/commit/747f38d83909cd50f4150d638c1eb79e53ff8678))

## [1.50.0](https://github.com/engram-app/Engram-obsidian/compare/1.49.4...1.50.0) (2026-12-30)


### Features

* **i18n:** translate new plugin strings ([#946](https://github.com/engram-app/Engram-obsidian/issues/946)) ([ea75cd0](https://github.com/engram-app/Engram-obsidian/commit/ea75cd079e99788da0a826168950a71443f68de6))


### Bug Fixes

* a deleted note stays deleted on a retry ([#968](https://github.com/engram-app/Engram-obsidian/issues/968)) ([065a056](https://github.com/engram-app/Engram-obsidian/commit/065a0566d2f393f05e1dd32ab2e96e7bcd016bb6))
* emptied notes open, and early edits are sent ([#948](https://github.com/engram-app/Engram-obsidian/issues/948)) ([0abb797](https://github.com/engram-app/Engram-obsidian/commit/0abb797e34945cd5fad7208b6609105eee670621))
* keep edits made while a note loads ([#956](https://github.com/engram-app/Engram-obsidian/issues/956)) ([561e83a](https://github.com/engram-app/Engram-obsidian/commit/561e83a265cd6aab85d9def50e136f618ba01203))
* keep edits made while notes swap names ([#963](https://github.com/engram-app/Engram-obsidian/issues/963)) ([7e3a0aa](https://github.com/engram-app/Engram-obsidian/commit/7e3a0aa969e2ff05a29309ee7eecef4218f789a5))
* keep outside files and case twins safe ([#938](https://github.com/engram-app/Engram-obsidian/issues/938)) ([355d207](https://github.com/engram-app/Engram-obsidian/commit/355d20700263c0d786fd3a758f111445e7ed1f9d))
* keep typing through creates, renames, restarts ([#942](https://github.com/engram-app/Engram-obsidian/issues/942)) ([e9f5e47](https://github.com/engram-app/Engram-obsidian/commit/e9f5e47ac7f5eb0ed849cfb697f9228f4d216c63))
* merge an edit after an early app close ([#965](https://github.com/engram-app/Engram-obsidian/issues/965)) ([b722e68](https://github.com/engram-app/Engram-obsidian/commit/b722e68fa1d364c8d652c352ecafdaeef46b23b1))
* move a large renamed note before its text ([#964](https://github.com/engram-app/Engram-obsidian/issues/964)) ([19d009f](https://github.com/engram-app/Engram-obsidian/commit/19d009f5b328ec94f9eaebd39784bdb433d4115a))
* sync a new note at a waiting file's path ([#957](https://github.com/engram-app/Engram-obsidian/issues/957)) ([9eb78d1](https://github.com/engram-app/Engram-obsidian/commit/9eb78d1996f519ab08a3f8f9bc791a08b7d6a8c1))
* sync a new note made at an old name ([#943](https://github.com/engram-app/Engram-obsidian/issues/943)) ([e83ee04](https://github.com/engram-app/Engram-obsidian/commit/e83ee04e70c62131ce4312c606fe57c7e9f1e010))
* take the server's name after a missed rename ([#951](https://github.com/engram-app/Engram-obsidian/issues/951)) ([a113d8e](https://github.com/engram-app/Engram-obsidian/commit/a113d8ea129f528848da94264c33d520a7b084f7))
* upload edits to notes over 4 MB ([#958](https://github.com/engram-app/Engram-obsidian/issues/958)) ([efd5778](https://github.com/engram-app/Engram-obsidian/commit/efd57781993a2234e9cc17dd83118f589774ed13))


### Performance Improvements

* ask for the note count alone when full ([#954](https://github.com/engram-app/Engram-obsidian/issues/954)) ([cb83a23](https://github.com/engram-app/Engram-obsidian/commit/cb83a23b0b5d337f0c5ce0cf33878b3aaa9883c5))

## [1.49.4](https://github.com/engram-app/Engram-obsidian/compare/1.49.3...1.49.4) (2026-12-29)


### Bug Fixes

* finish a device link after Obsidian reloads ([#920](https://github.com/engram-app/Engram-obsidian/issues/920)) ([2696e4c](https://github.com/engram-app/Engram-obsidian/commit/2696e4cbf15f29beefb65a84727e8accb6627a88))
* keep both values when two devices edit one property ([#932](https://github.com/engram-app/Engram-obsidian/issues/932)) ([4fb320f](https://github.com/engram-app/Engram-obsidian/commit/4fb320f1d43e920a96011ad737f81c7cd65016b5))
* keep newer attachments and canvas cards ([#930](https://github.com/engram-app/Engram-obsidian/issues/930)) ([2050f84](https://github.com/engram-app/Engram-obsidian/commit/2050f847402b4e111d8b5c06776045c46298f817))
* name the search limit, keep unanswered uploads ([#940](https://github.com/engram-app/Engram-obsidian/issues/940)) ([04767d7](https://github.com/engram-app/Engram-obsidian/commit/04767d732824b88e19888116095601b1efc74035))
* pull all waits, and says when it stopped ([#934](https://github.com/engram-app/Engram-obsidian/issues/934)) ([c2c9b3c](https://github.com/engram-app/Engram-obsidian/commit/c2c9b3c3cc6721103e7437aead8a662706912c10))

## [1.49.3](https://github.com/engram-app/Engram-obsidian/compare/1.49.2...1.49.3) (2026-12-29)


### Bug Fixes

* keep and retry attachments during catch-up ([#919](https://github.com/engram-app/Engram-obsidian/issues/919)) ([fa3ac0e](https://github.com/engram-app/Engram-obsidian/commit/fa3ac0e53147256250bdfaa63f6fe819d32cca85))
* stop five ways an open note loses text ([#922](https://github.com/engram-app/Engram-obsidian/issues/922)) ([331e3e7](https://github.com/engram-app/Engram-obsidian/commit/331e3e75ef99a6981c50e85dee643d737ee59f88))
* stop re-uploading notes over the plan limit ([#927](https://github.com/engram-app/Engram-obsidian/issues/927)) ([7139f88](https://github.com/engram-app/Engram-obsidian/commit/7139f88370555e4991f880cb308f53849321f140))

## [1.49.2](https://github.com/engram-app/Engram-obsidian/compare/1.49.1...1.49.2) (2026-12-28)


### Bug Fixes

* notes that trade names keep their text ([#915](https://github.com/engram-app/Engram-obsidian/issues/915)) ([48e5523](https://github.com/engram-app/Engram-obsidian/commit/48e5523219571ec1c7d6e27db854acc14bcc61f6))

## [1.49.1](https://github.com/engram-app/Engram-obsidian/compare/1.49.0...1.49.1) (2026-12-27)


### Bug Fixes

* a folder rename no longer splits a note ([#907](https://github.com/engram-app/Engram-obsidian/issues/907)) ([e381c5b](https://github.com/engram-app/Engram-obsidian/commit/e381c5babc6d9b86718a2e022e53b82ac503b4d3))
* a note keeps its text when names change ([#912](https://github.com/engram-app/Engram-obsidian/issues/912)) ([f2416ec](https://github.com/engram-app/Engram-obsidian/commit/f2416ec22a7d2545487b8dd30dfb68932af21ecb))
* keep numbers in properties as typed ([#906](https://github.com/engram-app/Engram-obsidian/issues/906)) ([bcd4c09](https://github.com/engram-app/Engram-obsidian/commit/bcd4c0969deaa606b50260cf3dcbfc83222375bc))
* late news no longer undoes a rename or delete ([#903](https://github.com/engram-app/Engram-obsidian/issues/903)) ([6e30f8f](https://github.com/engram-app/Engram-obsidian/commit/6e30f8f87f0d63f9a602eb5ab552c0cc1de74a19))

## [1.49.0](https://github.com/engram-app/Engram-obsidian/compare/1.48.2...1.49.0) (2026-12-27)


### Features

* keep older notes a first sync replaces ([#878](https://github.com/engram-app/Engram-obsidian/issues/878)) ([15624fe](https://github.com/engram-app/Engram-obsidian/commit/15624fefefc82f37427053c6aef85c65514017a0))


### Bug Fixes

* hold note writes while a rename waits ([#898](https://github.com/engram-app/Engram-obsidian/issues/898)) ([716708b](https://github.com/engram-app/Engram-obsidian/commit/716708b2079a227f6dad4390b60329e40d123559))
* keep an edit when a rename lands mid-read ([#889](https://github.com/engram-app/Engram-obsidian/issues/889)) ([2fb2b36](https://github.com/engram-app/Engram-obsidian/commit/2fb2b36b58c8e3cf16ed4152c94aa2591ce2be20))
* keep both texts until the copy is written ([#901](https://github.com/engram-app/Engram-obsidian/issues/901)) ([d4ca1b8](https://github.com/engram-app/Engram-obsidian/commit/d4ca1b8a6bdfe9d4f36d726a38d2c0568c092f62))
* keep newer text when typing before load ([#893](https://github.com/engram-app/Engram-obsidian/issues/893)) ([0d7a941](https://github.com/engram-app/Engram-obsidian/commit/0d7a9413129cffb0d7e1da1970c25a8290ab4a34))
* keep offline edits when renames cross ([#884](https://github.com/engram-app/Engram-obsidian/issues/884)) ([b7f7293](https://github.com/engram-app/Engram-obsidian/commit/b7f7293831f17efa4df885d9041cfbf8d5dc0e6c))
* keep properties that are still being typed ([#886](https://github.com/engram-app/Engram-obsidian/issues/886)) ([71af38c](https://github.com/engram-app/Engram-obsidian/commit/71af38cfae74ad799284970cb01b5811edf98c4c))
* keep typing when renamed before load ([#896](https://github.com/engram-app/Engram-obsidian/issues/896)) ([931a835](https://github.com/engram-app/Engram-obsidian/commit/931a835253eb0ed32e1c77954c46975bb2c6b1d5))
* log why an idle note needed a repair ([#880](https://github.com/engram-app/Engram-obsidian/issues/880)) ([7de5702](https://github.com/engram-app/Engram-obsidian/commit/7de5702d16eb07adb51c24804db2133212812326))
* no doubled or lost text after a restart ([#876](https://github.com/engram-app/Engram-obsidian/issues/876)) ([519a657](https://github.com/engram-app/Engram-obsidian/commit/519a657cff70cc66f6597d6929984f0f8b950ac9))
* no false conflict copy after a delete ([#891](https://github.com/engram-app/Engram-obsidian/issues/891)) ([1e96dda](https://github.com/engram-app/Engram-obsidian/commit/1e96ddaad923332cf3a93f42ccd2cbc5c2bd81d4))
* run type and lint checks before push ([#875](https://github.com/engram-app/Engram-obsidian/issues/875)) ([31df3ef](https://github.com/engram-app/Engram-obsidian/commit/31df3ef31873ffa81aa3cc2314606775868d19bd))
* stop translate job failing on URL keys ([#881](https://github.com/engram-app/Engram-obsidian/issues/881)) ([d745027](https://github.com/engram-app/Engram-obsidian/commit/d74502796ed24e84116d741cac8021d7fc6bbf39))
* the startup check always runs ([#872](https://github.com/engram-app/Engram-obsidian/issues/872)) ([df90e40](https://github.com/engram-app/Engram-obsidian/commit/df90e40b08d2b7ef8fb010da597165112d61220b))

## [1.48.2](https://github.com/engram-app/Engram-obsidian/compare/1.48.1...1.48.2) (2026-12-25)


### Bug Fixes

* keep edits the server has not confirmed ([#818](https://github.com/engram-app/Engram-obsidian/issues/818)) ([6726ae9](https://github.com/engram-app/Engram-obsidian/commit/6726ae952619568805f72077a47058be7e8038fc))

## [1.48.1](https://github.com/engram-app/Engram-obsidian/compare/1.48.0...1.48.1) (2026-12-25)


### Bug Fixes

* replay queued notes over the live channel ([#867](https://github.com/engram-app/Engram-obsidian/issues/867)) ([6ab2558](https://github.com/engram-app/Engram-obsidian/commit/6ab2558729b5593aabf0b598e1f563abea49e562))
* stop syncing a vault the server deleted ([#863](https://github.com/engram-app/Engram-obsidian/issues/863)) ([3212a4c](https://github.com/engram-app/Engram-obsidian/commit/3212a4c927bdda717fb02bd3404fca5f2b425299))
* stop upload sweeps that cannot succeed ([#864](https://github.com/engram-app/Engram-obsidian/issues/864)) ([f0387f1](https://github.com/engram-app/Engram-obsidian/commit/f0387f18f875673f60f7d010e9080259d0e8eb5a))

## [1.48.0](https://github.com/engram-app/Engram-obsidian/compare/1.47.0...1.48.0) (2026-12-24)


### Features

* hold notes the folder limit refuses ([#856](https://github.com/engram-app/Engram-obsidian/issues/856)) ([54cbfae](https://github.com/engram-app/Engram-obsidian/commit/54cbfaeba441afe06fcefa162207afbb6ed2ffdc))


### Bug Fixes

* keep unsynced edits when a rename lands ([#857](https://github.com/engram-app/Engram-obsidian/issues/857)) ([25eb046](https://github.com/engram-app/Engram-obsidian/commit/25eb0466a02d6ee5a15d0ab16616bb3f8dc4a2d9))
* merge an offline edit instead of copying it ([#850](https://github.com/engram-app/Engram-obsidian/issues/850)) ([dd61d0e](https://github.com/engram-app/Engram-obsidian/commit/dd61d0e47e22fa2ac3fd026b22a5eab0d192d293))
* send held notes when a folder is deleted ([#861](https://github.com/engram-app/Engram-obsidian/issues/861)) ([ab5650e](https://github.com/engram-app/Engram-obsidian/commit/ab5650e96721995b1ab1544e55fcae88124f91c4))
* stop upload storms after one refusal ([#860](https://github.com/engram-app/Engram-obsidian/issues/860)) ([573516a](https://github.com/engram-app/Engram-obsidian/commit/573516ad0ab24737df0f654a5a3b88a1d6f58499))

## [1.47.0](https://github.com/engram-app/Engram-obsidian/compare/1.46.3...1.47.0) (2026-12-24)


### Features

* skip machine-made folders on upload ([#853](https://github.com/engram-app/Engram-obsidian/issues/853)) ([a7028d4](https://github.com/engram-app/Engram-obsidian/commit/a7028d4a15fba8b5c3b2222ca552efa1c0d9857c))

## [1.46.3](https://github.com/engram-app/Engram-obsidian/compare/1.46.2...1.46.3) (2026-12-23)


### Bug Fixes

* keep a card added to an empty-looking board ([#851](https://github.com/engram-app/Engram-obsidian/issues/851)) ([e1da5cb](https://github.com/engram-app/Engram-obsidian/commit/e1da5cb88483d4c0fe7b6caa21f64ed51b2f7b39))

## [1.46.2](https://github.com/engram-app/Engram-obsidian/compare/1.46.1...1.46.2) (2026-12-23)


### Bug Fixes

* keep a line saved during a server update ([#848](https://github.com/engram-app/Engram-obsidian/issues/848)) ([b0c34b0](https://github.com/engram-app/Engram-obsidian/commit/b0c34b0ee5bc8dd064011daba1341507b53c1cdc))
* keep both texts when two devices create a note ([#814](https://github.com/engram-app/Engram-obsidian/issues/814)) ([7862e1c](https://github.com/engram-app/Engram-obsidian/commit/7862e1c245a5e7c557350e8c9c7a31a6a8513ae8))
* keep unsynced edits in the orphan sweep ([#839](https://github.com/engram-app/Engram-obsidian/issues/839)) ([2395d6c](https://github.com/engram-app/Engram-obsidian/commit/2395d6cdfde8c111adffe47cc0f6c22cc47066dd))
* rename then restart doubles the text ([#844](https://github.com/engram-app/Engram-obsidian/issues/844)) ([7bbe0d8](https://github.com/engram-app/Engram-obsidian/commit/7bbe0d8d4e7e871448383b53650c4f2ace9c334f))

## [1.46.1](https://github.com/engram-app/Engram-obsidian/compare/1.46.0...1.46.1) (2026-12-23)


### Bug Fixes

* batch live folder creates ([#821](https://github.com/engram-app/Engram-obsidian/issues/821)) ([caf73d3](https://github.com/engram-app/Engram-obsidian/commit/caf73d3b14967f643ce9ef40097c5aadde109151))
* keep login when a refresh reply is lost ([#826](https://github.com/engram-app/Engram-obsidian/issues/826)) ([1226200](https://github.com/engram-app/Engram-obsidian/commit/1226200c914549ce2ef294a8ca1f8cc3576375ec))
* keep offline edits of a renamed note ([#829](https://github.com/engram-app/Engram-obsidian/issues/829)) ([76d58e7](https://github.com/engram-app/Engram-obsidian/commit/76d58e7376b27a13a2a88e5c760f0f707d16558a))
* keep offline edits when a room catches up ([#831](https://github.com/engram-app/Engram-obsidian/issues/831)) ([8dfdcef](https://github.com/engram-app/Engram-obsidian/commit/8dfdcef78ecee3e6a211a10d2512669dc39ed004))
* keep one index path per note on moves ([#816](https://github.com/engram-app/Engram-obsidian/issues/816)) ([8a7bad9](https://github.com/engram-app/Engram-obsidian/commit/8a7bad95bf46074924ef852c26cec0c1bb31a3d7))
* look up a note's path without a vault scan ([#828](https://github.com/engram-app/Engram-obsidian/issues/828)) ([e948205](https://github.com/engram-app/Engram-obsidian/commit/e948205c4cb43190ad771abcd8255a67bd3764db))
* wait for the file before binding a note ([#836](https://github.com/engram-app/Engram-obsidian/issues/836)) ([d26dd1b](https://github.com/engram-app/Engram-obsidian/commit/d26dd1b4dabeb564b6f1f492a620ca3029120061))

## [1.46.0](https://github.com/engram-app/Engram-obsidian/compare/1.45.2...1.46.0) (2026-12-22)


### Features

* emit canonical frontmatter via Rust core ([#794](https://github.com/engram-app/Engram-obsidian/issues/794)) ([2a4da8a](https://github.com/engram-app/Engram-obsidian/commit/2a4da8a11ed10b6391adea5794a14d8b835da1bb))


### Bug Fixes

* upload notes refused at the cap once it lifts ([#809](https://github.com/engram-app/Engram-obsidian/issues/809)) ([2eb97fe](https://github.com/engram-app/Engram-obsidian/commit/2eb97febf35ea4438c93713efa205e5eeac6c945))

## [1.45.2](https://github.com/engram-app/Engram-obsidian/compare/1.45.1...1.45.2) (2026-12-22)


### Bug Fixes

* never write an attachment over a note ([#802](https://github.com/engram-app/Engram-obsidian/issues/802)) ([4b3c44f](https://github.com/engram-app/Engram-obsidian/commit/4b3c44fbc48297577330232f0a9bbe8a4a6ff81a))
* sync i18n core, lighten pre-push hook ([#801](https://github.com/engram-app/Engram-obsidian/issues/801)) ([360950f](https://github.com/engram-app/Engram-obsidian/commit/360950f61e22d7d800c3b85fb3b23e9b2b60334f))

## [1.45.1](https://github.com/engram-app/Engram-obsidian/compare/1.45.0...1.45.1) (2026-12-22)


### Bug Fixes

* keep quoted frontmatter keys on sync ([#795](https://github.com/engram-app/Engram-obsidian/issues/795)) ([ce365da](https://github.com/engram-app/Engram-obsidian/commit/ce365da332ba3680eb68a19fa8fba3345b63b938))

## [1.45.0](https://github.com/engram-app/Engram-obsidian/compare/1.44.2...1.45.0) (2026-12-16)


### Features

* attachment format v3 compression ([#791](https://github.com/engram-app/Engram-obsidian/issues/791)) ([cd268d7](https://github.com/engram-app/Engram-obsidian/commit/cd268d7637c3eecef578b8a3271700da7da0c100))

## [1.44.2](https://github.com/engram-app/Engram-obsidian/compare/1.44.1...1.44.2) (2026-12-16)


### Bug Fixes

* stop writing legacy syncedHashes ([#789](https://github.com/engram-app/Engram-obsidian/issues/789)) ([12cc860](https://github.com/engram-app/Engram-obsidian/commit/12cc860d1d7066476de85100cb068e70d615d7f8))

## [1.44.1](https://github.com/engram-app/Engram-obsidian/compare/1.44.0...1.44.1) (2026-12-16)


### Bug Fixes

* treat attachment 503 as pending ([#786](https://github.com/engram-app/Engram-obsidian/issues/786)) ([62d1744](https://github.com/engram-app/Engram-obsidian/commit/62d174433450a4c02a03c3367717675361b4d1b2))

## [1.44.0](https://github.com/engram-app/Engram-obsidian/compare/1.43.1...1.44.0) (2026-12-16)


### Features

* direct-to-S3 attachments; &gt;11 MB files sync ([#778](https://github.com/engram-app/Engram-obsidian/issues/778)) ([fe1ab71](https://github.com/engram-app/Engram-obsidian/commit/fe1ab71c120e0a9d4980f959ce2e83f615d5b17d))
* vendor the shared direct-transfer core ([#783](https://github.com/engram-app/Engram-obsidian/issues/783)) ([fd0aa94](https://github.com/engram-app/Engram-obsidian/commit/fd0aa949058644f5a260e927de1f45da8e409235))


### Bug Fixes

* pin semver past ReDoS advisory ([#781](https://github.com/engram-app/Engram-obsidian/issues/781)) ([a17a667](https://github.com/engram-app/Engram-obsidian/commit/a17a667db2cfe2ca0281f9d3aa5b1324eef1575d))
* socket auth in header, needs server 0.113.2+ ([#779](https://github.com/engram-app/Engram-obsidian/issues/779)) ([d61a08c](https://github.com/engram-app/Engram-obsidian/commit/d61a08c21d54271f7d3007b243a00ae6dc9e0736))
* sync vendored i18n core ([#784](https://github.com/engram-app/Engram-obsidian/issues/784)) ([7ede80a](https://github.com/engram-app/Engram-obsidian/commit/7ede80a1a5388069dc4738076c9d9b9af55e4c1a))

## [1.43.1](https://github.com/engram-app/Engram-obsidian/compare/1.43.0...1.43.1) (2026-12-15)


### Bug Fixes

* run fork PR jobs on GitHub-hosted runners ([#759](https://github.com/engram-app/Engram-obsidian/issues/759)) ([6a4eef5](https://github.com/engram-app/Engram-obsidian/commit/6a4eef59685642cd24e89cbb488052487f6979af))
* seed empty folders in batches ([#777](https://github.com/engram-app/Engram-obsidian/issues/777)) ([1e5098c](https://github.com/engram-app/Engram-obsidian/commit/1e5098c1186f59dafc8854d25266cd4e20941616))

## [1.43.0](https://github.com/engram-app/Engram-obsidian/compare/1.42.0...1.43.0) (2026-12-12)


### Features

* CRDT lineage generation and recovery ([#770](https://github.com/engram-app/Engram-obsidian/issues/770)) ([df4ce83](https://github.com/engram-app/Engram-obsidian/commit/df4ce83327c9a8b80fc21114930282cdbba9a270))
* **i18n:** translate new plugin strings ([#774](https://github.com/engram-app/Engram-obsidian/issues/774)) ([5782b51](https://github.com/engram-app/Engram-obsidian/commit/5782b5127d6f3f4a7952b66c5e4f960b96880d68))


### Bug Fixes

* skip downloading identical attachments ([#772](https://github.com/engram-app/Engram-obsidian/issues/772)) ([65bb3fb](https://github.com/engram-app/Engram-obsidian/commit/65bb3fbdc52db55235e017d82c54e73cc8b24fd4))

## [1.42.0](https://github.com/engram-app/Engram-obsidian/compare/1.41.4...1.42.0) (2026-12-11)


### Features

* tell users about outside-vault imports ([#769](https://github.com/engram-app/Engram-obsidian/issues/769)) ([8cba1da](https://github.com/engram-app/Engram-obsidian/commit/8cba1daf631234a6e172ecd744c4be51855844dc))


### Bug Fixes

* harden sync path validation ([#760](https://github.com/engram-app/Engram-obsidian/issues/760)) ([84745d8](https://github.com/engram-app/Engram-obsidian/commit/84745d87f3ba59f41f1deae7d835b25ac37b32cf))
* never sync or move files outside the vault ([#762](https://github.com/engram-app/Engram-obsidian/issues/762)) ([1da7800](https://github.com/engram-app/Engram-obsidian/commit/1da7800821df365346d8a7a6be133a7bc65aa32f))

## [1.41.4](https://github.com/engram-app/Engram-obsidian/compare/1.41.3...1.41.4) (2026-12-10)


### Bug Fixes

* defer catch-up and self-heal until ready ([#740](https://github.com/engram-app/Engram-obsidian/issues/740)) ([164d999](https://github.com/engram-app/Engram-obsidian/commit/164d9994735ffe138fb04702644ee09d4f89e54d))

## [1.41.3](https://github.com/engram-app/Engram-obsidian/compare/1.41.2...1.41.3) (2026-12-09)


### Bug Fixes

* **sync:** hold restored folder op until index sync ([#757](https://github.com/engram-app/Engram-obsidian/issues/757)) ([e6bac2f](https://github.com/engram-app/Engram-obsidian/commit/e6bac2fb0b1dcb7ef6ec647a8cc39256e937bc21))

## [1.41.2](https://github.com/engram-app/Engram-obsidian/compare/1.41.1...1.41.2) (2026-12-06)


### Bug Fixes

* deliver offline deletes, restore if stale ([#746](https://github.com/engram-app/Engram-obsidian/issues/746)) ([ae6f70a](https://github.com/engram-app/Engram-obsidian/commit/ae6f70a79aaed366fa75c0f0ae395bdf8e5005a7))

## [1.41.1](https://github.com/engram-app/Engram-obsidian/compare/1.41.0...1.41.1) (2026-12-06)


### Bug Fixes

* sweep again when a named create wait ends ([#743](https://github.com/engram-app/Engram-obsidian/issues/743)) ([8854d56](https://github.com/engram-app/Engram-obsidian/commit/8854d560dc015366412e480b0efd6853017df034))
* **sync:** move explicit folders on rename, clean dropped chains ([#750](https://github.com/engram-app/Engram-obsidian/issues/750)) ([e4867c6](https://github.com/engram-app/Engram-obsidian/commit/e4867c65a259b2da10f190d5733ca4021cfc8177))
* **sync:** never record an unproven fan-out head ([#748](https://github.com/engram-app/Engram-obsidian/issues/748)) ([470c375](https://github.com/engram-app/Engram-obsidian/commit/470c37506f9b0fae0f3d02b82b1c32c7bca3ba94))
* **sync:** stale explicit-list poll must not revive a renamed folder ([#751](https://github.com/engram-app/Engram-obsidian/issues/751)) ([bb180a4](https://github.com/engram-app/Engram-obsidian/commit/bb180a4e20daa770d5e5b7e9db3ed3c647739e17))

## [1.41.0](https://github.com/engram-app/Engram-obsidian/compare/1.40.0...1.41.0) (2026-12-05)


### Features

* **i18n:** translate new plugin strings ([#723](https://github.com/engram-app/Engram-obsidian/issues/723)) ([3e1ccb0](https://github.com/engram-app/Engram-obsidian/commit/3e1ccb04f04f0d62a68540b95e4de622bfe2f219))
* **log:** client log diet with a hard send budget ([#676](https://github.com/engram-app/Engram-obsidian/issues/676)) ([0208efc](https://github.com/engram-app/Engram-obsidian/commit/0208efc385b978731eb7444d1598976979c32bc2))
* **sync:** recheck refusals, account_paused kind, start-up self-pause ([#714](https://github.com/engram-app/Engram-obsidian/issues/714)) ([7362b0f](https://github.com/engram-app/Engram-obsidian/commit/7362b0fde9e1d1485b2fbe080700e9b0565e7e53))


### Bug Fixes

* **deps:** override cross-spawn and minimatch to patched versions ([#733](https://github.com/engram-app/Engram-obsidian/issues/733)) ([6fe04d9](https://github.com/engram-app/Engram-obsidian/commit/6fe04d9eaff63c93d6060e268164a4840849cc6c))
* honor create retry_after on channel path ([#739](https://github.com/engram-app/Engram-obsidian/issues/739)) ([04bf13d](https://github.com/engram-app/Engram-obsidian/commit/04bf13d106420acd458df6300d8d88185027635f))
* never re-upload a just-downloaded attachment ([#729](https://github.com/engram-app/Engram-obsidian/issues/729)) ([2256f8c](https://github.com/engram-app/Engram-obsidian/commit/2256f8c8c52bf6e08f40574c3bc657872be7d8fd))
* request storms and cross-vault index claims ([#735](https://github.com/engram-app/Engram-obsidian/issues/735)) ([097848e](https://github.com/engram-app/Engram-obsidian/commit/097848eef961350405aa9b7bceecc31b45835042))
* store credentials in SecretStorage ([#734](https://github.com/engram-app/Engram-obsidian/issues/734)) ([56c9fe7](https://github.com/engram-app/Engram-obsidian/commit/56c9fe74007781c7111f07bc9302c72368ff180e))
* **sync:** announce skips id-map repoint when id already maps to an existing file ([#707](https://github.com/engram-app/Engram-obsidian/issues/707)) ([9eb8c3a](https://github.com/engram-app/Engram-obsidian/commit/9eb8c3aa49e05f1bd327287bcc69ce06be6ff036))
* **sync:** fall back to vault trash when OS trash refuses ([#744](https://github.com/engram-app/Engram-obsidian/issues/744)) ([99959ef](https://github.com/engram-app/Engram-obsidian/commit/99959ef0f55a140a28c7621d9b148dcbbb1c3a0f))
* **sync:** fence old folder path at op ack seq ([#725](https://github.com/engram-app/Engram-obsidian/issues/725)) ([0ad93d5](https://github.com/engram-app/Engram-obsidian/commit/0ad93d50f6d6e2a3839f8f3fef9b9e5654d50ba5))
* **sync:** follow a move of a folder never learned ([#715](https://github.com/engram-app/Engram-obsidian/issues/715)) ([74d3efa](https://github.com/engram-app/Engram-obsidian/commit/74d3efa072f55fde3e1e4b02651faa9825139df4))
* **sync:** follow folder moves into new parents ([#742](https://github.com/engram-app/Engram-obsidian/issues/742)) ([5ab09b7](https://github.com/engram-app/Engram-obsidian/commit/5ab09b7719b3a64e9920b8149e554a6ef648d4e7))
* **sync:** leave old folder on batch rename ([#726](https://github.com/engram-app/Engram-obsidian/issues/726)) ([46b569d](https://github.com/engram-app/Engram-obsidian/commit/46b569d0f2eab5824084bcb343a4ff1ea11e0332))
* **sync:** park name-taken creates and renames ([#727](https://github.com/engram-app/Engram-obsidian/issues/727)) ([e9d46ea](https://github.com/engram-app/Engram-obsidian/commit/e9d46ea06b4892d1f3af0b84afb263ea83eff1bc))
* **sync:** remove parents a followed move empties ([#747](https://github.com/engram-app/Engram-obsidian/issues/747)) ([cc16fa5](https://github.com/engram-app/Engram-obsidian/commit/cc16fa5305cc8e9e20b91e946ba6bbb16096726b))
* **sync:** restart re-stages op claims; exact folder resolver ([#717](https://github.com/engram-app/Engram-obsidian/issues/717)) ([556a1eb](https://github.com/engram-app/Engram-obsidian/commit/556a1ebfd624381a880b64a96c6d9f4beb715ed8))
* **sync:** send file mtime and ctime on CRDT create and edit ([#719](https://github.com/engram-app/Engram-obsidian/issues/719)) ([e12a1b0](https://github.com/engram-app/Engram-obsidian/commit/e12a1b012b315bbd1b75fcc4fef9e04320286ce7))
* **sync:** server-known while discovery writes a note ([#730](https://github.com/engram-app/Engram-obsidian/issues/730)) ([b3d88bc](https://github.com/engram-app/Engram-obsidian/commit/b3d88bc6ca6f1336816a2a10b3eb0062fccc1f83))
* **sync:** typed first-sync preview failures, no empty folders ([#704](https://github.com/engram-app/Engram-obsidian/issues/704)) ([0867238](https://github.com/engram-app/Engram-obsidian/commit/08672384773a07748b01a58927c2b6e91ae4f6c5))

## [1.40.0](https://github.com/engram-app/Engram-obsidian/compare/1.39.3...1.40.0) (2026-11-19)


### Features

* **sync:** one folder_op per folder rename (Engram[#2523](https://github.com/engram-app/Engram-obsidian/issues/2523) S4) ([e0b460c](https://github.com/engram-app/Engram-obsidian/commit/e0b460c8a3152f4d025629041dfa380bb14d0a2d))


### Bug Fixes

* **queue:** stop vault-less replay POST loop ([#712](https://github.com/engram-app/Engram-obsidian/issues/712)) ([494483c](https://github.com/engram-app/Engram-obsidian/commit/494483cb64d23014755558d85f013c341f8f7065))
* **sync:** keep moved-away mark on engine folder create ([#708](https://github.com/engram-app/Engram-obsidian/issues/708)) ([ba04c12](https://github.com/engram-app/Engram-obsidian/commit/ba04c126fb362fd3198e17c49fd42325797bf965))
* **sync:** no false keep-both on identity move ([#711](https://github.com/engram-app/Engram-obsidian/issues/711)) ([ab83d3c](https://github.com/engram-app/Engram-obsidian/commit/ab83d3c728a34c212ec138e8dd74876c45c6ac12))

## [1.39.3](https://github.com/engram-app/Engram-obsidian/compare/1.39.2...1.39.3) (2026-11-14)


### Bug Fixes

* **copy:** match plan copy to what prod enforces ([#699](https://github.com/engram-app/Engram-obsidian/issues/699)) ([1e5a05f](https://github.com/engram-app/Engram-obsidian/commit/1e5a05ff0c869b6fada64c01ec4568ac43e76bae))
* **crdt:** open frontmatter on a CRLF fence ([#697](https://github.com/engram-app/Engram-obsidian/issues/697)) ([3916b40](https://github.com/engram-app/Engram-obsidian/commit/3916b409908fbf118243782e184dda8b33918c3e))
* **i18n:** drop stale cap from search toast ([#695](https://github.com/engram-app/Engram-obsidian/issues/695)) ([a15a158](https://github.com/engram-app/Engram-obsidian/commit/a15a158dc76bdd0c390a72ddb068a0b5bda838ba))
* stop the Obsidian client reverting remote edits ([#683](https://github.com/engram-app/Engram-obsidian/issues/683)) ([597289f](https://github.com/engram-app/Engram-obsidian/commit/597289f1fdaa08d243b69c5318c872415e25da74))

## [1.39.2](https://github.com/engram-app/Engram-obsidian/compare/1.39.1...1.39.2) (2026-11-03)


### Bug Fixes

* apply fan-outs per note in order and wait out own flush ([#663](https://github.com/engram-app/Engram-obsidian/issues/663)) ([2421144](https://github.com/engram-app/Engram-obsidian/commit/2421144a8ac1151bf6f6b64d6bff307b47b36363))
* batch attachment deletes into one request ([#671](https://github.com/engram-app/Engram-obsidian/issues/671)) ([03b2be1](https://github.com/engram-app/Engram-obsidian/commit/03b2be1ddc809c7e30626d8fee3229cce3280bc9))
* **deps:** override minimatch to ^11.0.1 ([#672](https://github.com/engram-app/Engram-obsidian/issues/672)) ([69acbb2](https://github.com/engram-app/Engram-obsidian/commit/69acbb2a387250e25fcfa1c1b5825ab3e29728d7))
* lost-edit bundle (sweep push, created-note edit, unacked re-send, rename re-key) ([#673](https://github.com/engram-app/Engram-obsidian/issues/673)) ([09dc2cd](https://github.com/engram-app/Engram-obsidian/commit/09dc2cd03f968ebb535eb35fd2cbdf1e8de076be))
* **sync:** no delete copy for unedited resumed doc ([#678](https://github.com/engram-app/Engram-obsidian/issues/678)) ([231acd5](https://github.com/engram-app/Engram-obsidian/commit/231acd5c574f9fa317d8f710ea17cd640af3a104))

## [1.39.1](https://github.com/engram-app/Engram-obsidian/compare/1.39.0...1.39.1) (2026-10-29)


### Bug Fixes

* stop CRDT room starts outside the heal budget ([#660](https://github.com/engram-app/Engram-obsidian/issues/660)) ([59833d5](https://github.com/engram-app/Engram-obsidian/commit/59833d574b4b568e10ad6af21eb37f516deb032d))

## [1.39.0](https://github.com/engram-app/Engram-obsidian/compare/1.38.1...1.39.0) (2026-10-28)


### Features

* keep update-required state on screen until resolved ([#635](https://github.com/engram-app/Engram-obsidian/issues/635)) ([7d8f128](https://github.com/engram-app/Engram-obsidian/commit/7d8f128ea18faa54b798097121a67121f93f9df8))


### Bug Fixes

* **crdt:** disk follows the doc at the write itself ([#653](https://github.com/engram-app/Engram-obsidian/issues/653)) ([8dbcb42](https://github.com/engram-app/Engram-obsidian/commit/8dbcb42b482e22e8530465b361b6ab6d51e0d3cf))
* **crdt:** hold local input until a discovered note's server state loads ([#640](https://github.com/engram-app/Engram-obsidian/issues/640)) ([765f8d8](https://github.com/engram-app/Engram-obsidian/commit/765f8d86a0a6b348406d7bdd098e4e877e0cff9c))
* **i18n:** sync core, reject added currency signs ([#639](https://github.com/engram-app/Engram-obsidian/issues/639)) ([dd7653a](https://github.com/engram-app/Engram-obsidian/commit/dd7653a2d1a8034d526406a4409139c526c14301))
* **sync:** pool idle heal rooms, back off frame latch ([#644](https://github.com/engram-app/Engram-obsidian/issues/644)) ([0a5dc6c](https://github.com/engram-app/Engram-obsidian/commit/0a5dc6ca1cad69ca5e5b5018d0894d6734952d65))
* **sync:** revive restored note ids, no binary drift copy ([#642](https://github.com/engram-app/Engram-obsidian/issues/642)) ([e8eca5b](https://github.com/engram-app/Engram-obsidian/commit/e8eca5bb3268531c77694dea82710757af9b4af0))

## [1.38.1](https://github.com/engram-app/Engram-obsidian/compare/1.38.0...1.38.1) (2026-10-24)


### Bug Fixes

* **deps:** override fast-uri for advisory ([#626](https://github.com/engram-app/Engram-obsidian/issues/626)) ([9e81e7c](https://github.com/engram-app/Engram-obsidian/commit/9e81e7c089fd2e37139048b5ac65c8fcf4963c19))
* **sync:** claim index paths only after create ack; back off bulk creates ([#631](https://github.com/engram-app/Engram-obsidian/issues/631)) ([101e74f](https://github.com/engram-app/Engram-obsidian/commit/101e74f1e4d2fae268240d371672b5423e64f0b3))
* **sync:** handle 410 blob_missing on attachment pulls ([#625](https://github.com/engram-app/Engram-obsidian/issues/625)) ([141b28b](https://github.com/engram-app/Engram-obsidian/commit/141b28bea0baeeb21bc6fe6f96f8575eefa807c8))

## [1.38.0](https://github.com/engram-app/Engram-obsidian/compare/1.37.1...1.38.0) (2026-10-21)


### Features

* **sync:** send file ctime with note pushes ([#617](https://github.com/engram-app/Engram-obsidian/issues/617)) ([b3dbc6e](https://github.com/engram-app/Engram-obsidian/commit/b3dbc6e92d217a52ec5d39ba336f626453eb4cce))

## [1.37.1](https://github.com/engram-app/Engram-obsidian/compare/1.37.0...1.37.1) (2026-10-21)


### Bug Fixes

* **sync:** sync preview counts respect the ignore list ([#598](https://github.com/engram-app/Engram-obsidian/issues/598)) ([45130ce](https://github.com/engram-app/Engram-obsidian/commit/45130ce7f0da2c630625dd80a22ecaf728245dac))

## [1.37.0](https://github.com/engram-app/Engram-obsidian/compare/1.36.1...1.37.0) (2026-10-21)


### Features

* **e2e:** expose a sync quiescence snapshot ([#608](https://github.com/engram-app/Engram-obsidian/issues/608)) ([a7625a4](https://github.com/engram-app/Engram-obsidian/commit/a7625a4fb18664bcf10c919a9627e158726e243a))
* measure LCA merges that drop a concurrent edit ([#616](https://github.com/engram-app/Engram-obsidian/issues/616)) ([fce39ac](https://github.com/engram-app/Engram-obsidian/commit/fce39ac771cba26d1887c432542d2357fdb7280e))


### Bug Fixes

* **i18n:** sync core with backend (cs, uk pins) ([#614](https://github.com/engram-app/Engram-obsidian/issues/614)) ([1264efb](https://github.com/engram-app/Engram-obsidian/commit/1264efbea368dd13684ebb3fb75301a33316a0ef))
* merge concurrent edits on a discovered note ([#615](https://github.com/engram-app/Engram-obsidian/issues/615)) ([665a009](https://github.com/engram-app/Engram-obsidian/commit/665a009e75b2be605ab11528d5c06054e5b2a3c4))
* merge history-less drift that sits on the delta ([#611](https://github.com/engram-app/Engram-obsidian/issues/611)) ([4e334fb](https://github.com/engram-app/Engram-obsidian/commit/4e334fbdc191b269239a127a610c055bd07800dc))
* stop all REST traffic after a 426 refusal ([#607](https://github.com/engram-app/Engram-obsidian/issues/607)) ([c89556a](https://github.com/engram-app/Engram-obsidian/commit/c89556a68977e50840f2e0c234f2b4d7f89cbb6e))
* stop attachment raw→JSON fallback loop ([#609](https://github.com/engram-app/Engram-obsidian/issues/609)) ([f7eb72c](https://github.com/engram-app/Engram-obsidian/commit/f7eb72c62462d897af5b5dc32572205cf244c2b0))


### Performance Improvements

* **crdt:** diff room-free delivery against acked base ([#618](https://github.com/engram-app/Engram-obsidian/issues/618)) ([e3747eb](https://github.com/engram-app/Engram-obsidian/commit/e3747eb6b428d4174abd6b0338fc7e56b999e20b))

## [1.36.1](https://github.com/engram-app/Engram-obsidian/compare/1.36.0...1.36.1) (2026-10-19)


### Bug Fixes

* **crdt:** stop duplicate note ids and deaf editors ([#603](https://github.com/engram-app/Engram-obsidian/issues/603)) ([f7899b9](https://github.com/engram-app/Engram-obsidian/commit/f7899b9d9902e7bbb41f2d2303eeaa8fbed396f9))
* **link:** clearer expired-code modal with Generate new code ([#600](https://github.com/engram-app/Engram-obsidian/issues/600)) ([9864d87](https://github.com/engram-app/Engram-obsidian/commit/9864d87858409feba60ec6451be38d0dde2995e4))
* **sync:** catch-up drift check reads the row after its file read ([#602](https://github.com/engram-app/Engram-obsidian/issues/602)) ([1facf71](https://github.com/engram-app/Engram-obsidian/commit/1facf71231e3e23ba77048f82a29b000c687ccdf))
* **sync:** two first-sync races (drift copy, empty create) ([#605](https://github.com/engram-app/Engram-obsidian/issues/605)) ([fcbf71d](https://github.com/engram-app/Engram-obsidian/commit/fcbf71d2d9d967dc810e1ba3482affee9748523e))

## [1.36.0](https://github.com/engram-app/Engram-obsidian/compare/1.35.0...1.36.0) (2026-10-17)


### Features

* **i18n:** add Turkish, Polish and Indonesian ([#589](https://github.com/engram-app/Engram-obsidian/issues/589)) ([18abfb6](https://github.com/engram-app/Engram-obsidian/commit/18abfb667ca84fbbfe3d8ee2f7dd15f7500e8126))


### Bug Fixes

* batch empty-folder seeding, back off on 429 ([#593](https://github.com/engram-app/Engram-obsidian/issues/593)) ([d10200a](https://github.com/engram-app/Engram-obsidian/commit/d10200aa6368023a41045a529a0fe3de51179036))
* **sync:** first-sync cap storm, mid-sync trashing, echo flood ([#591](https://github.com/engram-app/Engram-obsidian/issues/591)) ([1b8a9c8](https://github.com/engram-app/Engram-obsidian/commit/1b8a9c8c4f54757309fd0680871e0e968b867d9d))


### Reverts

* batch empty-folder seeding ([#593](https://github.com/engram-app/Engram-obsidian/issues/593)) ([#594](https://github.com/engram-app/Engram-obsidian/issues/594)) ([56d5f8e](https://github.com/engram-app/Engram-obsidian/commit/56d5f8e49c98e69be4afbae290859b34c122afaa))

## [1.35.0](https://github.com/engram-app/Engram-obsidian/compare/1.34.1...1.35.0) (2026-10-14)


### Features

* **i18n:** fill in the account language from Obsidian's ([#576](https://github.com/engram-app/Engram-obsidian/issues/576)) ([3b6935a](https://github.com/engram-app/Engram-obsidian/commit/3b6935a90ced73dfb1ed2dc12f4c284c1aad3362))
* **legal:** show pending legal changes in Obsidian ([#587](https://github.com/engram-app/Engram-obsidian/issues/587)) ([217ca9c](https://github.com/engram-app/Engram-obsidian/commit/217ca9c786b4d85187ecc0473236e279a0e12dee))


### Bug Fixes

* **i18n:** write catalogs in a stable key order ([#585](https://github.com/engram-app/Engram-obsidian/issues/585)) ([45e1b6d](https://github.com/engram-app/Engram-obsidian/commit/45e1b6d183082888110e8656a26b19001b007a69))

## [1.34.1](https://github.com/engram-app/Engram-obsidian/compare/1.34.0...1.34.1) (2026-10-12)


### Bug Fixes

* **i18n:** translate Sync Center headings, split pt/pt-BR ([#582](https://github.com/engram-app/Engram-obsidian/issues/582)) ([381b1ec](https://github.com/engram-app/Engram-obsidian/commit/381b1ec4e33f21367df49a0a0f4914837adec671))

## [1.34.0](https://github.com/engram-app/Engram-obsidian/compare/1.33.4...1.34.0) (2026-10-12)


### Features

* **i18n:** translategemma pipeline, vi and ms ([#575](https://github.com/engram-app/Engram-obsidian/issues/575)) ([08afc7a](https://github.com/engram-app/Engram-obsidian/commit/08afc7ac66331836fbbb047c413384b55b485752))
* send feedback from Obsidian ([#574](https://github.com/engram-app/Engram-obsidian/issues/574)) ([2338d6a](https://github.com/engram-app/Engram-obsidian/commit/2338d6a1ddd5b15a60e8b378c7d451645b3d5cc2))


### Bug Fixes

* **sync:** CRDT discovery flush re-read as a local edit ([#580](https://github.com/engram-app/Engram-obsidian/issues/580)) ([e82cc1a](https://github.com/engram-app/Engram-obsidian/commit/e82cc1a3e9b9e089255d84d82f266becb4428732))

## [1.33.4](https://github.com/engram-app/Engram-obsidian/compare/1.33.3...1.33.4) (2026-10-11)


### Bug Fixes

* push conflict copies instead of trashing them ([#572](https://github.com/engram-app/Engram-obsidian/issues/572)) ([bea9e2a](https://github.com/engram-app/Engram-obsidian/commit/bea9e2aac17a2fd7300203251abbc23bf4c39134))

## [1.33.3](https://github.com/engram-app/Engram-obsidian/compare/1.33.2...1.33.3) (2026-10-11)


### Bug Fixes

* keep unpushed edit when strand-heal flushes ([#570](https://github.com/engram-app/Engram-obsidian/issues/570)) ([a54d685](https://github.com/engram-app/Engram-obsidian/commit/a54d685fd6fa42bfe8566a86d5b50a7bd00744bf))

## [1.33.2](https://github.com/engram-app/Engram-obsidian/compare/1.33.1...1.33.2) (2026-10-10)


### Bug Fixes

* stamp genesis baseline from the projection ([#567](https://github.com/engram-app/Engram-obsidian/issues/567)) ([d1f9713](https://github.com/engram-app/Engram-obsidian/commit/d1f97139bad1fd59f7aa914d7a544685fc752ca1))

## [1.33.1](https://github.com/engram-app/Engram-obsidian/compare/1.33.0...1.33.1) (2026-10-10)


### Bug Fixes

* make first sync self-healing (no silent unsynced files) ([#565](https://github.com/engram-app/Engram-obsidian/issues/565)) ([e6e655c](https://github.com/engram-app/Engram-obsidian/commit/e6e655c90cbbbc5aa228dcc0ca3da84833a9a464))

## [1.33.0](https://github.com/engram-app/Engram-obsidian/compare/1.32.0...1.33.0) (2026-10-09)


### Features

* **link:** send a device name when starting the link ([#559](https://github.com/engram-app/Engram-obsidian/issues/559)) ([369f863](https://github.com/engram-app/Engram-obsidian/commit/369f8639d8566babd600b8bf325f32a800b3b25b))
* **sync:** log how long the sync gate was closed ([#560](https://github.com/engram-app/Engram-obsidian/issues/560)) ([0203f4a](https://github.com/engram-app/Engram-obsidian/commit/0203f4a883f678c3c77f495afa0bc67de2e26894))


### Bug Fixes

* replay renames/deletes made while sync is gated ([#563](https://github.com/engram-app/Engram-obsidian/issues/563)) ([7451286](https://github.com/engram-app/Engram-obsidian/commit/74512869a598c03d75867cd51003e415bf69c941))
* **sync:** re-prompt users who close first-sync setup ([#564](https://github.com/engram-app/Engram-obsidian/issues/564)) ([fc0c215](https://github.com/engram-app/Engram-obsidian/commit/fc0c21551ac201cee9d36f470dc01fa7f6c990eb))
* **sync:** stop replay_produced_no_files firing on steady-state polls ([#556](https://github.com/engram-app/Engram-obsidian/issues/556)) ([38b333a](https://github.com/engram-app/Engram-obsidian/commit/38b333a59bb1d7f0ef3c945b0c50cf95e6218f68))


### Performance Improvements

* raw attachments, push window, Rust WASM core ([#1877](https://github.com/engram-app/Engram-obsidian/issues/1877)) ([#555](https://github.com/engram-app/Engram-obsidian/issues/555)) ([a64ad11](https://github.com/engram-app/Engram-obsidian/commit/a64ad113c0f26df8bd07f93bed2b56e829822f78))

## [1.32.0](https://github.com/engram-app/Engram-obsidian/compare/1.31.3...1.32.0) (2026-10-02)


### Features

* **i18n:** translate the Sync Center name in all 10 locales ([#549](https://github.com/engram-app/Engram-obsidian/issues/549)) ([fb27177](https://github.com/engram-app/Engram-obsidian/commit/fb271771c5bd4bcb0ddf1a12f2f55474ffbf7fd6))


### Bug Fixes

* **deps:** clear the brace-expansion, fast-uri and moment advisories ([#550](https://github.com/engram-app/Engram-obsidian/issues/550)) ([ba60f2d](https://github.com/engram-app/Engram-obsidian/commit/ba60f2d416a49db881035499d31d1467d95ea378))
* **privacy:** scrub paths from remote logs ([#546](https://github.com/engram-app/Engram-obsidian/issues/546)) ([eb5db5f](https://github.com/engram-app/Engram-obsidian/commit/eb5db5f27a93347119e0ef1fe4ea28edee60c8e4))

## [1.31.3](https://github.com/engram-app/Engram-obsidian/compare/1.31.2...1.31.3) (2026-09-26)


### Bug Fixes

* **sync:** deliver held CRDT edits via the durable queue ([#537](https://github.com/engram-app/Engram-obsidian/issues/537)) ([5dcd84b](https://github.com/engram-app/Engram-obsidian/commit/5dcd84b0fcfce5950fdfc05acfee831548b10933))
* **sync:** never adopt an empty mint buffer over the server's note ([#543](https://github.com/engram-app/Engram-obsidian/issues/543)) ([c1f0320](https://github.com/engram-app/Engram-obsidian/commit/c1f032040258c39b310a440badf80d26137ce821))
* **sync:** stop opening a note from wiping it to 0 bytes ([#539](https://github.com/engram-app/Engram-obsidian/issues/539)) ([769a928](https://github.com/engram-app/Engram-obsidian/commit/769a9282e2c5d53e085c35e88968a4581ccc18a0))

## [1.31.2](https://github.com/engram-app/Engram-obsidian/compare/1.31.1...1.31.2) (2026-09-25)


### Bug Fixes

* **sync:** retry the crdt join after the user finishes onboarding ([#535](https://github.com/engram-app/Engram-obsidian/issues/535)) ([33d2a39](https://github.com/engram-app/Engram-obsidian/commit/33d2a3971276a1783738c09c89f32501d73ea607))

## [1.31.1](https://github.com/engram-app/Engram-obsidian/compare/1.31.0...1.31.1) (2026-09-23)


### Bug Fixes

* **i18n:** defer seven frozen t() maps, raise minAppVersion to 1.8.7 ([#532](https://github.com/engram-app/Engram-obsidian/issues/532)) ([724a6cb](https://github.com/engram-app/Engram-obsidian/commit/724a6cb9b0e98d3e40a54e8bfd5f9e0be25ca64d))

## [1.31.0](https://github.com/engram-app/Engram-obsidian/compare/1.30.0...1.31.0) (2026-09-23)


### Features

* **i18n:** localize the plugin UI into 10 languages ([#525](https://github.com/engram-app/Engram-obsidian/issues/525)) ([2ffb0ea](https://github.com/engram-app/Engram-obsidian/commit/2ffb0ea5cddbac1e65a903c67dbe7d908b9b4623))
* **sync:** offer a diagnostics opt-in on first-run sync setup ([#528](https://github.com/engram-app/Engram-obsidian/issues/528)) ([83425cc](https://github.com/engram-app/Engram-obsidian/commit/83425cccdc01cc6d528d28e9b8cf56e0a39b0091))

## [1.30.0](https://github.com/engram-app/Engram-obsidian/compare/1.29.0...1.30.0) (2026-09-18)


### Features

* **remote-log:** mark gate-bypassing entries as forced on the wire ([#514](https://github.com/engram-app/Engram-obsidian/issues/514)) ([8e572f5](https://github.com/engram-app/Engram-obsidian/commit/8e572f51bf1de6a8129ea854d1b12d1d642b502b))


### Bug Fixes

* drop display:contents from the Stats grid ([#518](https://github.com/engram-app/Engram-obsidian/issues/518)) ([62ce074](https://github.com/engram-app/Engram-obsidian/commit/62ce0745bf8b7965ee15a82d820141c4c63fc467))

## [1.29.0](https://github.com/engram-app/Engram-obsidian/compare/1.28.0...1.29.0) (2026-09-09)


### Features

* **sync:** report plugin version, and surface the backend's version floor ([#512](https://github.com/engram-app/Engram-obsidian/issues/512)) ([12130c1](https://github.com/engram-app/Engram-obsidian/commit/12130c108391ae02f7258040e95dcf641638dd89))


### Bug Fixes

* **diagnostics:** hash vault paths before remote logging ([#510](https://github.com/engram-app/Engram-obsidian/issues/510)) ([45fdc3d](https://github.com/engram-app/Engram-obsidian/commit/45fdc3d8236bcce509058fa8398fde6c114b2b2a))

## [1.28.0](https://github.com/engram-app/Engram-obsidian/compare/1.27.0...1.28.0) (2026-09-05)


### Features

* **settings:** add the setup video to the Welcome tab and README ([#506](https://github.com/engram-app/Engram-obsidian/issues/506)) ([b3e95cb](https://github.com/engram-app/Engram-obsidian/commit/b3e95cb59ef6b4b34b7a726626a7e55967e5d584))

## [1.27.0](https://github.com/engram-app/Engram-obsidian/compare/1.26.0...1.27.0) (2026-09-05)


### Features

* **crdt:** record a room-free delivery so it stops taking a room ([#500](https://github.com/engram-app/Engram-obsidian/issues/500)) ([7a62a21](https://github.com/engram-app/Engram-obsidian/commit/7a62a210dc824749c1b6c2a6aeb05cafc9171761))
* drop the waitlist prompt, send new users to sign-up ([#504](https://github.com/engram-app/Engram-obsidian/issues/504)) ([17ab8a8](https://github.com/engram-app/Engram-obsidian/commit/17ab8a8eb81ec0e4dddd41b66f7d51534b6ed2a8))
* **sync-center:** surface notes that synced but are not searchable ([#503](https://github.com/engram-app/Engram-obsidian/issues/503)) ([91e9c97](https://github.com/engram-app/Engram-obsidian/commit/91e9c975d07aedab62d939723b1d3ea9e8d21010))


### Bug Fixes

* **copy:** purge dead limit reasons and stale plan claims ([#502](https://github.com/engram-app/Engram-obsidian/issues/502)) ([a2049ee](https://github.com/engram-app/Engram-obsidian/commit/a2049eea92f681ccaeda378ec621ca5d5c245757))

## [1.26.0](https://github.com/engram-app/Engram-obsidian/compare/1.25.0...1.26.0) (2026-09-02)


### Features

* **crdt:** deliver queued edits for idle notes without a room ([#496](https://github.com/engram-app/Engram-obsidian/issues/496)) ([05d3223](https://github.com/engram-app/Engram-obsidian/commit/05d3223187f27d0702606691042b4820d4d9151e))


### Bug Fixes

* **crdt:** a tombstoned id must not start a reconcile ([#492](https://github.com/engram-app/Engram-obsidian/issues/492)) ([4d6eccc](https://github.com/engram-app/Engram-obsidian/commit/4d6eccc55bac5d09060a5da3172f1c1e86d26a7a))
* **crdt:** re-drive the create for an orphaned index claim ([#497](https://github.com/engram-app/Engram-obsidian/issues/497)) ([421d4fd](https://github.com/engram-app/Engram-obsidian/commit/421d4fdc871665ffe39d85f13cf7b6f4eb84cf48))
* **crdt:** review follow-ups on room-free queue delivery ([#498](https://github.com/engram-app/Engram-obsidian/issues/498)) ([570a7fb](https://github.com/engram-app/Engram-obsidian/commit/570a7fba612d412c28353d58b1d23a5ec2c47a06))
* **crdt:** table-cell editor corruption + trim redundant sync status surfaces ([#487](https://github.com/engram-app/Engram-obsidian/issues/487)) ([296b08e](https://github.com/engram-app/Engram-obsidian/commit/296b08e18c0f86efc5fc3fe38d73a9964810ee93))
* **sync:** a rename carries the note's sync evidence ([#490](https://github.com/engram-app/Engram-obsidian/issues/490)) ([43194b3](https://github.com/engram-app/Engram-obsidian/commit/43194b39456bfbaebd57ebed8e17d71372c9d6de))

## [1.25.0](https://github.com/engram-app/Engram-obsidian/compare/1.24.3...1.25.0) (2026-08-30)


### Features

* **search:** tell Free users which notes are outside the index cap ([#481](https://github.com/engram-app/Engram-obsidian/issues/481)) ([a56a8d1](https://github.com/engram-app/Engram-obsidian/commit/a56a8d1533df19536a0ea013384ae0a296b9d93a))


### Bug Fixes

* **crdt:** don't converge a note whose local file is empty ([#477](https://github.com/engram-app/Engram-obsidian/issues/477)) ([#478](https://github.com/engram-app/Engram-obsidian/issues/478)) ([649f3f5](https://github.com/engram-app/Engram-obsidian/commit/649f3f513381667e8e12bb5b11382935ee1f8d24))
* **crdt:** drop the dead phantom-binding repair ([#484](https://github.com/engram-app/Engram-obsidian/issues/484)) ([#485](https://github.com/engram-app/Engram-obsidian/issues/485)) ([806c478](https://github.com/engram-app/Engram-obsidian/commit/806c47871d25458676ca7905e41564b433b0eff8))
* **crdt:** never mint over a live committed claim ([#482](https://github.com/engram-app/Engram-obsidian/issues/482)) ([0f7f535](https://github.com/engram-app/Engram-obsidian/commit/0f7f535dda43cbd3fea4f0170d000d78f18f2ac1))
* **push:** don't drop a real edit when the mint is refused ([#486](https://github.com/engram-app/Engram-obsidian/issues/486)) ([7a80841](https://github.com/engram-app/Engram-obsidian/commit/7a80841bd451131b379be8dba4d1baf95ec9bdeb))

## [1.24.3](https://github.com/engram-app/Engram-obsidian/compare/1.24.2...1.24.3) (2026-08-26)


### Bug Fixes

* **auth:** stop offering API keys to tiers that cannot use them ([#470](https://github.com/engram-app/Engram-obsidian/issues/470)) ([9809720](https://github.com/engram-app/Engram-obsidian/commit/9809720a19565e59461c4f099ae650c3ab4ca873))
* **crdt:** [#1409](https://github.com/engram-app/Engram-obsidian/issues/1409) — room-free cold-note convergence, per-vault identity, and two path consolidations ([#474](https://github.com/engram-app/Engram-obsidian/issues/474)) ([c39d2a4](https://github.com/engram-app/Engram-obsidian/commit/c39d2a401c0db2b8888f46769bf7048f719e85bb))
* **crdt:** gate create-ack self-heal enroll on isLiveBound ([#1409](https://github.com/engram-app/Engram-obsidian/issues/1409)) ([#466](https://github.com/engram-app/Engram-obsidian/issues/466)) ([0925c40](https://github.com/engram-app/Engram-obsidian/commit/0925c403cea65f970ace2cc931bbb7c6d196cad2))
* **sync:** close pushFile's TOCTOU reentrancy race ([#467](https://github.com/engram-app/Engram-obsidian/issues/467)) ([cf48339](https://github.com/engram-app/Engram-obsidian/commit/cf483399bdbc7bf734afa997c9500fd09b3e79dc))

## [1.24.2](https://github.com/engram-app/Engram-obsidian/compare/1.24.1...1.24.2) (2026-08-24)


### Bug Fixes

* **crdt:** stop the genesis history probe pinning a Y.Doc per note ([#464](https://github.com/engram-app/Engram-obsidian/issues/464)) ([867495e](https://github.com/engram-app/Engram-obsidian/commit/867495e550f3efc2c72c3b259e8537467e460024)), closes [#1409](https://github.com/engram-app/Engram-obsidian/issues/1409)

## [1.24.1](https://github.com/engram-app/Engram-obsidian/compare/1.24.0...1.24.1) (2026-08-23)


### Bug Fixes

* **crdt:** never ship a genesis frame for a note this device already has ([#460](https://github.com/engram-app/Engram-obsidian/issues/460)) ([efa4966](https://github.com/engram-app/Engram-obsidian/commit/efa4966df3503ab243a9a4305ed493e91b40d0ed))
* **device-flow:** stop the resume probe stalling the desktop link flow ([#461](https://github.com/engram-app/Engram-obsidian/issues/461)) ([91a01c9](https://github.com/engram-app/Engram-obsidian/commit/91a01c9012ebff6b3572b4c8680e4a576ddeac13))
* first-time connect and link UX ([#458](https://github.com/engram-app/Engram-obsidian/issues/458)) ([23bb305](https://github.com/engram-app/Engram-obsidian/commit/23bb3054bdb9196b95f0f1ef48b2475236f68fcc))
* **sync:** skip the blob fetch when we already hold the bytes; don't fail a push on reconcile ([#463](https://github.com/engram-app/Engram-obsidian/issues/463)) ([41cec4f](https://github.com/engram-app/Engram-obsidian/commit/41cec4f0737e507b35e484157d2828ad0d33f347))
* **sync:** stop re-uploading attachments the server already holds ([#462](https://github.com/engram-app/Engram-obsidian/issues/462)) ([d5cf0cc](https://github.com/engram-app/Engram-obsidian/commit/d5cf0cc31580990b14d0701def5ad43ead360cdd))

## [1.24.0](https://github.com/engram-app/Engram-obsidian/compare/1.23.1...1.24.0) (2026-08-20)


### Features

* **crdt:** send the genesis body with crdt_create ([#452](https://github.com/engram-app/Engram-obsidian/issues/452)) ([e557e35](https://github.com/engram-app/Engram-obsidian/commit/e557e35751b7c381af1102e7c0b90e052fd75926)), closes [#1409](https://github.com/engram-app/Engram-obsidian/issues/1409)


### Bug Fixes

* **crdt:** stop reporting a refused index frame as delivered ([#450](https://github.com/engram-app/Engram-obsidian/issues/450)) ([d64ffc8](https://github.com/engram-app/Engram-obsidian/commit/d64ffc80c92e6c83011cdf5a8661975bb39327f6))
* **plan:** drop the plan verdict when the server changes ([#457](https://github.com/engram-app/Engram-obsidian/issues/457)) ([bc0a404](https://github.com/engram-app/Engram-obsidian/commit/bc0a404f0a5730946b4a52fcd0a7b5f67ecde1ac))
* **sync:** probe the empty-trust guard by id, not by event.path ([#449](https://github.com/engram-app/Engram-obsidian/issues/449)) ([fb4d70b](https://github.com/engram-app/Engram-obsidian/commit/fb4d70b3bd7e5264a0520b95fca9457a4679c932))
* **sync:** stop offering freshly pulled notes back as uploads ([#454](https://github.com/engram-app/Engram-obsidian/issues/454)) ([f4895ea](https://github.com/engram-app/Engram-obsidian/commit/f4895ea6050487cb52c4dbe38b84cf39f19533fd))
* **vault:** stop one sync creating two vaults ([#456](https://github.com/engram-app/Engram-obsidian/issues/456)) ([5a68e60](https://github.com/engram-app/Engram-obsidian/commit/5a68e60cb644adb70467bad5d9c832442e72b2d2))

## [1.23.1](https://github.com/engram-app/Engram-obsidian/compare/1.23.0...1.23.1) (2026-08-18)


### Bug Fixes

* **sync:** a freshly minted note_id is never server-known ([#447](https://github.com/engram-app/Engram-obsidian/issues/447)) ([20d9ea1](https://github.com/engram-app/Engram-obsidian/commit/20d9ea1021c0fc2010f69ac31ba6cd737f5c1b83))

## [1.23.0](https://github.com/engram-app/Engram-obsidian/compare/1.22.0...1.23.0) (2026-08-18)


### Features

* **crdt:** client half of the index CRDT — SyncStore over filemeta_v0 ([#431](https://github.com/engram-app/Engram-obsidian/issues/431)) ([d0a6c99](https://github.com/engram-app/Engram-obsidian/commit/d0a6c9944aea3f75d63fb18829583652796a4480))
* **device-flow:** carry the code in the verification URL ([#428](https://github.com/engram-app/Engram-obsidian/issues/428)) ([2623680](https://github.com/engram-app/Engram-obsidian/commit/2623680b58d1df137b6503f3cc2527180703ae0c))


### Bug Fixes

* **privacy:** delete the unquoted-path regex, redact the known path exactly ([#438](https://github.com/engram-app/Engram-obsidian/issues/438)) ([99c1953](https://github.com/engram-app/Engram-obsidian/commit/99c1953df2fc6d147483692e414e8ed46d0d28a2))
* **privacy:** scrub unquoted vault paths from error messages ([#437](https://github.com/engram-app/Engram-obsidian/issues/437)) ([fdc13d0](https://github.com/engram-app/Engram-obsidian/commit/fdc13d01e3b7cd6bc479d64f0acdc09d9a66a935))
* **privacy:** stop logging vault paths ([#436](https://github.com/engram-app/Engram-obsidian/issues/436)) ([b21f9a3](https://github.com/engram-app/Engram-obsidian/commit/b21f9a36cda29bdf0c2d292315904687e5ca7c16))
* **sync:** a remote rename must move the note, not destroy and rebuild it ([#441](https://github.com/engram-app/Engram-obsidian/issues/441)) ([3ff7038](https://github.com/engram-app/Engram-obsidian/commit/3ff7038587a66295669102400e9f0161133be5a5))
* **sync:** first-sync progress stream and server oracle ([#424](https://github.com/engram-app/Engram-obsidian/issues/424)) ([7a90941](https://github.com/engram-app/Engram-obsidian/commit/7a90941694341931772edc8d0630c5d81554c0fd))

## [1.22.0](https://github.com/engram-app/Engram-obsidian/compare/1.21.0...1.22.0) (2026-08-13)


### Features

* **sync:** one-click first sync when one side is empty ([#415](https://github.com/engram-app/Engram-obsidian/issues/415)) ([96cc320](https://github.com/engram-app/Engram-obsidian/commit/96cc320d3d8d4359bdee15435b633acd3b6e31e7))


### Bug Fixes

* **auth:** dispose replaced OAuth providers so token chains never fork ([#421](https://github.com/engram-app/Engram-obsidian/issues/421)) ([fb51656](https://github.com/engram-app/Engram-obsidian/commit/fb51656d139b739f9f389d7cb5294d9df0f3bfbc))
* honest failure UX + accurate first-sync progress ([#422](https://github.com/engram-app/Engram-obsidian/issues/422)) ([fd5663e](https://github.com/engram-app/Engram-obsidian/commit/fd5663ed9e816c1298693fcf8d023d1c0ce4ee76))
* **sync:** close every delete-push bypass the post-merge review found ([#419](https://github.com/engram-app/Engram-obsidian/issues/419)) ([c9d8c7d](https://github.com/engram-app/Engram-obsidian/commit/c9d8c7d26f8ea8d7a2c9fe8316bbc56d12b2322b))
* **sync:** delete-push fence — engine trashes and unsynced paths never delete server data ([#417](https://github.com/engram-app/Engram-obsidian/issues/417)) ([8a4b075](https://github.com/engram-app/Engram-obsidian/commit/8a4b0750d45d2e37141b8107a5a030b209511075)), closes [#416](https://github.com/engram-app/Engram-obsidian/issues/416)
* **sync:** report first-sync progress in file units ([#412](https://github.com/engram-app/Engram-obsidian/issues/412)) ([e60b478](https://github.com/engram-app/Engram-obsidian/commit/e60b4788af8214afb5f94de819cfbb91f21aef8a))

## [1.21.0](https://github.com/engram-app/Engram-obsidian/compare/1.20.1...1.21.0) (2026-08-09)


### Features

* **ci:** announce releases to the announcements channel, with a cap ([#398](https://github.com/engram-app/Engram-obsidian/issues/398)) ([e52a3d3](https://github.com/engram-app/Engram-obsidian/commit/e52a3d3d879e49686ee37b73bff340df539d4854))
* **settings:** merge Cloud and Self-hosted into one Connection tab ([#408](https://github.com/engram-app/Engram-obsidian/issues/408)) ([e2d70cc](https://github.com/engram-app/Engram-obsidian/commit/e2d70cc48223c863dac854fd6746c8ae3db21d5e))


### Bug Fixes

* **ci:** reconcile orphaned preview releases instead of trusting one event ([#397](https://github.com/engram-app/Engram-obsidian/issues/397)) ([289d234](https://github.com/engram-app/Engram-obsidian/commit/289d234dc1083ec120f9ab786c67835d7ec88188))
* **ci:** reconcile preview TAGS that outlived their release ([#400](https://github.com/engram-app/Engram-obsidian/issues/400)) ([d9c6b37](https://github.com/engram-app/Engram-obsidian/commit/d9c6b375d3fbc1448b7e7d51487df17b54418cf1))
* **deps:** raise the js-yaml override past GHSA-5p4m-2wfm-xmqj ([#402](https://github.com/engram-app/Engram-obsidian/issues/402)) ([519a202](https://github.com/engram-app/Engram-obsidian/commit/519a2027dcdfe9b83a1894afaa724ffca711f000))
* **sync:** drop the outbound CRDT work on a vault change ([#409](https://github.com/engram-app/Engram-obsidian/issues/409)) ([e67f199](https://github.com/engram-app/Engram-obsidian/commit/e67f1998e820aacf824c7b75f580b688ab5f2b61))
* **sync:** stamp outbound CRDT ops with their vault instead of wiping the outbox ([#410](https://github.com/engram-app/Engram-obsidian/issues/410)) ([81a32ba](https://github.com/engram-app/Engram-obsidian/commit/81a32ba33692c613a7f73e882baa9605c4300d6d))

## [1.20.1](https://github.com/engram-app/Engram-obsidian/compare/1.20.0...1.20.1) (2026-08-06)


### Bug Fixes

* **crdt:** stop dropping inserts at the frontmatter boundary (first-line typing corruption) ([#396](https://github.com/engram-app/Engram-obsidian/issues/396)) ([9d4f1e4](https://github.com/engram-app/Engram-obsidian/commit/9d4f1e4a7b5fca404e7a15b4c22a5e69de0f2d56))
* **sync:** id-keyed move must not discard content over an EMPTY target ([#394](https://github.com/engram-app/Engram-obsidian/issues/394)) ([efee0b6](https://github.com/engram-app/Engram-obsidian/commit/efee0b6d088de414e244f7edbca6e99090ad2899))

## [1.20.0](https://github.com/engram-app/Engram-obsidian/compare/1.19.0...1.20.0) (2026-08-05)


### Features

* **crdt:** make LCA three-way merge the default path ([#368](https://github.com/engram-app/Engram-obsidian/issues/368)) ([90b2127](https://github.com/engram-app/Engram-obsidian/commit/90b21279cc73b2284cfcbe08799f2dc81dd69bae)), closes [#364](https://github.com/engram-app/Engram-obsidian/issues/364)
* tag crdt join with client_type obsidian ([#389](https://github.com/engram-app/Engram-obsidian/issues/389)) ([a8ad8ab](https://github.com/engram-app/Engram-obsidian/commit/a8ad8abf858794134a96dc5465206e8bce94c752))


### Bug Fixes

* **deps:** clear three new audit advisories ([#385](https://github.com/engram-app/Engram-obsidian/issues/385)) ([a04129e](https://github.com/engram-app/Engram-obsidian/commit/a04129e120e658f5baf6c4125df3322924a11a24))
* repo-review remediation — safety/correctness fixes, dead-code purge, DRY consolidation ([#374](https://github.com/engram-app/Engram-obsidian/issues/374)) ([1baf9ad](https://github.com/engram-app/Engram-obsidian/commit/1baf9adacbe61d6c198bef69896ae14be39b4a97))
* **settings:** isConnected guard on the progress bar ([#379](https://github.com/engram-app/Engram-obsidian/issues/379)) ([bcaad06](https://github.com/engram-app/Engram-obsidian/commit/bcaad06913f4b8bc2e5cee6af9bc350531233fbd)), closes [#375](https://github.com/engram-app/Engram-obsidian/issues/375)

## [1.19.0](https://github.com/engram-app/Engram-obsidian/compare/1.18.1...1.19.0) (2026-07-31)


### Features

* adopt six Relay sync patterns (audit wave) ([40e4012](https://github.com/engram-app/Engram-obsidian/commit/40e40122474cd2a1ad6be4e0321d00c9daf670fd)), closes [#355](https://github.com/engram-app/Engram-obsidian/issues/355) [#356](https://github.com/engram-app/Engram-obsidian/issues/356) [#357](https://github.com/engram-app/Engram-obsidian/issues/357) [#358](https://github.com/engram-app/Engram-obsidian/issues/358) [#359](https://github.com/engram-app/Engram-obsidian/issues/359) [#360](https://github.com/engram-app/Engram-obsidian/issues/360)
* **logging:** remoteLogLevel severity threshold for RemoteLogger ([#333](https://github.com/engram-app/Engram-obsidian/issues/333)) ([c884067](https://github.com/engram-app/Engram-obsidian/commit/c8840670b5c476d72484a96a0bde4ef297cd77c5))


### Bug Fixes

* **crdt:** classify handshake frames, ungate the syncStep2 reply too ([#337](https://github.com/engram-app/Engram-obsidian/issues/337)) ([61fa5d0](https://github.com/engram-app/Engram-obsidian/commit/61fa5d0104a4f4be0e6f8fe262fb5274a433de33))
* **crdt:** delete-time artifacts, Relay correctness primitives, and verbose logs that reach Loki ([#348](https://github.com/engram-app/Engram-obsidian/issues/348)) ([67dd39b](https://github.com/engram-app/Engram-obsidian/commit/67dd39bb9cea6bec553ebfcff2e8559d00a50a6d))
* stop the push debounce leaking a phantom pending entry ([#352](https://github.com/engram-app/Engram-obsidian/issues/352)) ([312faa7](https://github.com/engram-app/Engram-obsidian/commit/312faa7f4f32f97c6bf530730822db9c5f18430b))
* **sync:** sweep per-note CRDT maps in destroy() ([#366](https://github.com/engram-app/Engram-obsidian/issues/366)) ([f58b8c1](https://github.com/engram-app/Engram-obsidian/commit/f58b8c1126ee7a75fbbceeab94c76d272f36ff9f)), closes [#290](https://github.com/engram-app/Engram-obsidian/issues/290)

## [1.18.1](https://github.com/engram-app/Engram-obsidian/compare/1.18.0...1.18.1) (2026-07-26)


### Bug Fixes

* **auth:** never send a request with an empty bearer token ([#336](https://github.com/engram-app/Engram-obsidian/issues/336)) ([ffe55b9](https://github.com/engram-app/Engram-obsidian/commit/ffe55b992a221c7c01eb68ca14e6263daa3e89cc))
* **crdt:** never gate the syncStep1 pull on the create-ack ([#335](https://github.com/engram-app/Engram-obsidian/issues/335)) ([cba7e14](https://github.com/engram-app/Engram-obsidian/commit/cba7e14b23fba1c57db32176b8d83c252396f665))
* **crdt:** rebuild client on Relay's model ([#331](https://github.com/engram-app/Engram-obsidian/issues/331)) ([6a0e81d](https://github.com/engram-app/Engram-obsidian/commit/6a0e81da33285748f75e02670f02a05c19ceb858))
* **crdt:** recover offline edits after switch-away ([#325](https://github.com/engram-app/Engram-obsidian/issues/325)) ([3b87e48](https://github.com/engram-app/Engram-obsidian/commit/3b87e4877e8b18077f1018c833207dd2733276b7))

## [1.18.0](https://github.com/engram-app/Engram-obsidian/compare/1.17.0...1.18.0) (2026-07-25)


### Features

* **crdt:** canvas onto CRDT — structural Yjs sync ([#306](https://github.com/engram-app/Engram-obsidian/issues/306) Phase B, plugin) ([#321](https://github.com/engram-app/Engram-obsidian/issues/321)) ([65335e9](https://github.com/engram-app/Engram-obsidian/commit/65335e905f69f70b34cc0603ef0b908e5c35a927))
* modal-free drift-conflict-copy for CRDT md double-divergence (refs [#306](https://github.com/engram-app/Engram-obsidian/issues/306)) ([#320](https://github.com/engram-app/Engram-obsidian/issues/320)) ([c71b15b](https://github.com/engram-app/Engram-obsidian/commit/c71b15bd60bda75f4459d33bbdbb36f94dcb983f))
* sync preview on the op-log socket feed (redo of [#311](https://github.com/engram-app/Engram-obsidian/issues/311), startup + vault-switch fixed) ([#314](https://github.com/engram-app/Engram-obsidian/issues/314)) ([e7c9c87](https://github.com/engram-app/Engram-obsidian/commit/e7c9c87afefd5e8fe4fe9d3a9fb8747cc14c9256))
* sync preview on the op-log socket feed; delete /notes/changes + /attachments/changes client path ([#311](https://github.com/engram-app/Engram-obsidian/issues/311)) ([bb25db0](https://github.com/engram-app/Engram-obsidian/commit/bb25db0c36cc5a95fef29d22a70547d3a5d73fd2))
* thread + persist the composite {seq,id} catch-up cursor ([#312](https://github.com/engram-app/Engram-obsidian/issues/312)) ([#315](https://github.com/engram-app/Engram-obsidian/issues/315)) ([f1ccc95](https://github.com/engram-app/Engram-obsidian/commit/f1ccc95727a25f18d648852349e9b91a7e3dda57))


### Bug Fixes

* CRDT error guards — replay mint refusal, enrollment retry, frame/flush logging ([#302](https://github.com/engram-app/Engram-obsidian/issues/302)) ([b3ef617](https://github.com/engram-app/Engram-obsidian/commit/b3ef617eae8be972506c1a4db9372c2bfe1e2781))
* **deps:** clear brace-expansion audit via bx5 + minimatch10 overrides ([#324](https://github.com/engram-app/Engram-obsidian/issues/324)) ([13f9b21](https://github.com/engram-app/Engram-obsidian/commit/13f9b212994617602188069f9bcc7946303d79c9))
* release the transient heal room after convergence commits (e2e fan-out flake root cause) ([#307](https://github.com/engram-app/Engram-obsidian/issues/307)) ([014879a](https://github.com/engram-app/Engram-obsidian/commit/014879abf4f25fdc74de0d2406f3256d83d22007))
* **sync:** guard delete-reconcile against identity-swap race ([#283](https://github.com/engram-app/Engram-obsidian/issues/283)) ([#316](https://github.com/engram-app/Engram-obsidian/issues/316)) ([ee5a8f9](https://github.com/engram-app/Engram-obsidian/commit/ee5a8f92f83844368d2e8f212dc6f3b0fd4a85bb))

## [1.17.0](https://github.com/engram-app/Engram-obsidian/compare/1.16.0...1.17.0) (2026-07-23)


### Features

* **settings:** adopt getSettingDefinitions (Obsidian 1.13 search) ([#286](https://github.com/engram-app/Engram-obsidian/issues/286)) ([797b340](https://github.com/engram-app/Engram-obsidian/commit/797b340a1170f4be6e30342cfeb2faba6259810c))


### Bug Fixes

* **crdt:** skip remote-merge flush of empty body on never-seeded doc ([#288](https://github.com/engram-app/Engram-obsidian/issues/288)) ([#289](https://github.com/engram-app/Engram-obsidian/issues/289)) ([7990494](https://github.com/engram-app/Engram-obsidian/commit/79904944cbea572846764639086ab32fb09e6076))

## [1.16.0](https://github.com/engram-app/Engram-obsidian/compare/1.15.0...1.16.0) (2026-07-23)


### Features

* **sim:** deterministic CRDT convergence sim tier — differential gate for [#282](https://github.com/engram-app/Engram-obsidian/issues/282) ([#294](https://github.com/engram-app/Engram-obsidian/issues/294)) ([64c284d](https://github.com/engram-app/Engram-obsidian/commit/64c284d14789b3ac8427bee4ba88a3b75a69e2f0))
* **sim:** model editor enrollment → history-full notes; re-enable seeded random convergence suite ([#298](https://github.com/engram-app/Engram-obsidian/issues/298)) ([b7da6c8](https://github.com/engram-app/Engram-obsidian/commit/b7da6c869c561ffcd9b94b3716046527d33397c7))


### Bug Fixes

* **sync:** content-hash-aware equal-seq fence — an equal-seq row with new content is no longer dropped ([#296](https://github.com/engram-app/Engram-obsidian/issues/296)) ([fd1095a](https://github.com/engram-app/Engram-obsidian/commit/fd1095a9ae111f2636b9d657f9ec05bfafa735ab))

## [1.15.0](https://github.com/engram-app/Engram-obsidian/compare/1.14.0...1.15.0) (2026-07-22)


### Features

* delete the REST Yjs transport — socket is the only delta path (Phase E3) ([#293](https://github.com/engram-app/Engram-obsidian/issues/293)) ([f78ae97](https://github.com/engram-app/Engram-obsidian/commit/f78ae97e65db862b8f33cee5ec71ac03611817b5))
* **sync:** rename is one create op — delete the tombstone-resurrect dance (Phase E2) ([#292](https://github.com/engram-app/Engram-obsidian/issues/292)) ([f9087eb](https://github.com/engram-app/Engram-obsidian/commit/f9087ebafd66cd87c7008646d931eb5d746c123e))
* **sync:** seq gap-heal — live ops self-heal missed deliveries (pairs backend [#1058](https://github.com/engram-app/Engram-obsidian/issues/1058)) ([#278](https://github.com/engram-app/Engram-obsidian/issues/278)) ([a40092a](https://github.com/engram-app/Engram-obsidian/commit/a40092a4e54ddf0841f58e8948bd2f303bbe753e))
* **sync:** seq-diff vault validator — integer diff, bounded re-serve, head-equality heal skip (Phase E1) ([#291](https://github.com/engram-app/Engram-obsidian/issues/291)) ([f793df5](https://github.com/engram-app/Engram-obsidian/commit/f793df5b7c946877c45043bdb80c26b281c9a350))
* **sync:** socket-native live-bound converge — delete the REST backstop (single-path D3) ([#284](https://github.com/engram-app/Engram-obsidian/issues/284)) ([0007287](https://github.com/engram-app/Engram-obsidian/commit/0007287a862e85faed858989558ea469a1f8ccb5))


### Bug Fixes

* **api:** bound the five direct requestUrl call sites ([#279](https://github.com/engram-app/Engram-obsidian/issues/279)) ([6c572b0](https://github.com/engram-app/Engram-obsidian/commit/6c572b0f740b158c61329d7fdb830d1191b27883))
* **crdt:** deliver the vault fan-out to live-bound notes ([#264](https://github.com/engram-app/Engram-obsidian/issues/264)) ([689ee6d](https://github.com/engram-app/Engram-obsidian/commit/689ee6d887288439e8e8ce3f17304f553d977bb1))
* **sync:** converge CRDT backfill via Yjs deltas ([#281](https://github.com/engram-app/Engram-obsidian/issues/281)) ([fc44075](https://github.com/engram-app/Engram-obsidian/commit/fc440757c4e5875c21c3bf68f8bb17df2b6c2784))

## [1.14.0](https://github.com/engram-app/Engram-obsidian/compare/1.13.2...1.14.0) (2026-07-21)


### Features

* **crdt:** create-before-edit — gate live send on create-ack (single-path D1) ([#266](https://github.com/engram-app/Engram-obsidian/issues/266)) ([dcaa5bb](https://github.com/engram-app/Engram-obsidian/commit/dcaa5bb417ac86cf12b84e4a6750a4b2404ea54c))


### Bug Fixes

* **ci:** enforce the no-bump rule and repo-qualify gh in the release job ([#273](https://github.com/engram-app/Engram-obsidian/issues/273)) ([55239b8](https://github.com/engram-app/Engram-obsidian/commit/55239b8c3769cb5fd3d4a2521885eb91d3010c82))

## [1.13.2](https://github.com/engram-app/Engram-obsidian/compare/1.13.0...1.13.2) (2026-07-21)


### Bug Fixes

* align local lint with the community scanner ([#271](https://github.com/engram-app/Engram-obsidian/issues/271)) ([0ae6a84](https://github.com/engram-app/Engram-obsidian/commit/0ae6a84b6e75a06bdd98425b4ab96f1812a14c57))
* **release:** guard fromJson so a release run does not fail the job ([#268](https://github.com/engram-app/Engram-obsidian/issues/268)) ([db51de9](https://github.com/engram-app/Engram-obsidian/commit/db51de9c7ef24c313523ce1d655e8c43e71dac0f))

## [1.13.0](https://github.com/engram-app/Engram-obsidian/compare/1.12.33...1.13.0) (2026-07-21)


### Features

* **release:** three-channel plugin release pipeline (per-PR / beta / stable) ([#250](https://github.com/engram-app/Engram-obsidian/issues/250)) ([555d14d](https://github.com/engram-app/Engram-obsidian/commit/555d14d803ac861cb479b4594ef5478c9fd1fa9a))


### Bug Fixes

* make bun.lock portable so the Obsidian scanner can resolve types ([#262](https://github.com/engram-app/Engram-obsidian/issues/262)) ([87f732b](https://github.com/engram-app/Engram-obsidian/commit/87f732bf2e8d8d7547cdfbd50d3f6070c18eb9de))
* **release:** write versions.json into the release PR, not post-merge ([#263](https://github.com/engram-app/Engram-obsidian/issues/263)) ([156abac](https://github.com/engram-app/Engram-obsidian/commit/156abace022aa21ba1a7824a4f4b58936cacbbbf))
