/* CC0 1.0 Universal plus Grant of Patent License. See LICENSE.md.
 * Forum integrations: source-bound access grants, the subscription resource handlers that keep them in step with
 * the subscription lifecycle, and their staff and member views. Forum.js calls this with the shared core and its
 * methods map.
 */
// hemp: mr-mantle:process/GrantSubscription
;(core, methods) => {
    const {
        F,
        S,
        E,
        now,
        millis,
        seqId,
        find,
        one,
        rows,
        create,
        update,
        pick,
        fail,
        missing,
        invalid,
        me,
        isOperator,
        site,
        revision,
        bump,
        staff,
        page,
        receipt,
        audit,
        systemAudit,
        grantActive,
        hash,
        topic,
        internalParty,
        articleReadable,
        plainText,
    } = core
    const SUB = 'mantle.product.subscription.'
    const HANDLERS = {
        initServiceName: 'mantle.forum.EntitlementServices.init#ForumAccess',
        renewServiceName: 'mantle.forum.EntitlementServices.renew#ForumAccess',
        revokeAccessServiceName:
            'mantle.forum.EntitlementServices.revoke#ForumAccess',
        restoreAccessServiceName:
            'mantle.forum.EntitlementServices.restore#ForumAccess',
        destroyServiceName:
            'mantle.forum.EntitlementServices.destroy#ForumAccess',
    }
    /* The scope a grant or binding names: the whole site, one of its categories, or an article. */
    function grantTarget(siteId, targetType, contactListId, wikiPageId) {
        if (targetType === 'site') return core.targetOf('site', siteId)
        if (targetType === 'article') {
            if (
                !wikiPageId ||
                !one('moqui.resource.wiki.WikiPage', { wikiPageId })
            )
                missing()
            return core.targetOf('article', wikiPageId)
        }
        if (targetType !== 'category' || !contactListId)
            invalid('Choose the site or one of its categories')
        const c = one(F + 'ForumCategory', { contactListId })
        if (!c || c.siteId !== siteId) missing()
        return core.targetOf('category', contactListId)
    }
    const scopeList = (target) =>
        core.targetKind(target) === 'category' ? target.targetRecordId : null
    const targetView = (row) => ({
        targetType: core.targetKind(row),
        targetId: core.targetIdOf(row),
    })
    function partyByHandle(siteId, handle) {
        const profile = handle
            ? one(S + 'PublicSiteProfile', { siteId, handle })
            : null
        if (!profile) missing()
        return profile.partyId
    }
    /* Staff see the source kind and period, never the subscription or order behind it. */
    const grantProjection = (g) => ({
        grantId: g.publicAccessGrantId,
        ...pick(
            g,
            'fromDate thruDate revokedDate reason revision',
        ),
        ...targetView(g),
        sourceType: core.grantSource(g),
        active: grantActive(g),
        handle:
            one(S + 'PublicSiteProfile', {
                siteId: g.siteId,
                partyId: g.partyId,
            })?.handle ?? null,
    })
    methods.setAccessGrant = (p) =>
        receipt(p, 'setAccessGrant', () => {
            site(p.siteId)
            const target = grantTarget(
                p.siteId,
                p.targetType,
                p.contactListId,
                p.wikiPageId,
            )
            staff(p.siteId, scopeList(target))
            if (!p.reason) invalid('A reason is required')
            if (p.thruDate != null && millis(p.thruDate) <= millis(now()))
                invalid('The grant must end in the future')
            const partyId = partyByHandle(p.siteId, p.handle)
            if (partyId === me())
                invalid('Staff cannot grant themselves access')
            // a grant of reading asks a recent sign-in, as a change of a role does (Forum.js); ending one asks none
            ec.resource.script('component://mr-mantle/service/mantle/public/RecentSignIn.js').required()
            const key = {
                partyId,
                siteId: p.siteId,
                ...target,
                sourceKindCode: 'manual',
            }
            const old = one(S + 'PublicAccessGrant', key, true),
                before = old ? Number(old.revision || 1) : null
            const fields = {
                fromDate: p.fromDate ?? now(),
                thruDate: p.thruDate ?? null,
                revokedDate: null,
                reason: p.reason,
                grantedByPartyId: me(),
                revision: (before || 0) + 1,
            }
            const g = old
                ? update(old, fields)
                : create(S + 'PublicAccessGrant', {
                      publicAccessGrantId: seqId(S + 'PublicAccessGrant'),
                      createdDate: now(),
                      ...key,
                      ...fields,
                  })
            audit(
                p.siteId,
                scopeList(target),
                'grant',
                g.publicAccessGrantId,
                'grant',
                p.reason,
                before,
                fields.revision,
            )
            bump(p.siteId)
            return { grantId: g.publicAccessGrantId, revision: fields.revision }
        })
    methods.endAccessGrant = (p) => {
        site(p.siteId)
        const g = one(
            S + 'PublicAccessGrant',
            { siteId: p.siteId, publicAccessGrantId: p.grantId },
            true,
        )
        if (!g) missing()
        staff(p.siteId, scopeList(g))
        if (core.grantSource(g) !== 'manual')
            fail(
                'Conflict',
                'A subscription grant follows its subscription and cannot be ended here',
            )
        revision({ revision: Number(g.revision || 1) }, p.expectedRevision)
        if (!p.reason) invalid('A reason is required')
        const next = Number(g.revision || 1) + 1
        update(g, { thruDate: now(), revision: next })
        audit(
            p.siteId,
            scopeList(g),
            'grant',
            g.publicAccessGrantId,
            'end-grant',
            p.reason,
            next - 1,
            next,
        )
        bump(p.siteId)
        return { revision: next }
    }
    methods.findAccessGrants = (p) => {
        site(p.siteId)
        staff(p.siteId, p.contactListId)
        const fields = { siteId: p.siteId }
        if (p.contactListId)
            Object.assign(fields, core.targetOf('category', p.contactListId))
        if (p.handle) fields.partyId = partyByHandle(p.siteId, p.handle)
        const pg = page(
                p,
                'grants:' +
                    p.siteId +
                    ':' +
                    (p.contactListId || '') +
                    ':' +
                    (p.handle || ''),
            ),
            list = Array.from(
                find(S + 'PublicAccessGrant', fields)
                    .orderBy('-createdDate,publicAccessGrantId')
                    .offset(pg.offset)
                    .limit(pg.limit + 1)
                    .list(),
            )
        return {
            grantList: list.slice(0, pg.limit).map(grantProjection),
            nextCursor:
                list.length > pg.limit ? pg.next(pg.offset + pg.limit) : null,
        }
    }
    /* Binding a subscription resource sets its lifecycle services, so only an operator changes it, and a bound
       resource keeps its scope: existing subscribers' grants were written for that scope. */
    methods.storeSubscriptionBinding = (p) => {
        site(p.siteId, true)
        if (!isOperator(p.siteId))
            fail('Unauthorized', 'An operator binds subscription resources')
        const resource = one(
            SUB + 'SubscriptionResource',
            { subscriptionResourceId: p.subscriptionResourceId },
            true,
        )
        if (!resource) missing()
        const target = grantTarget(
            p.siteId,
            p.targetType,
            p.contactListId,
            p.wikiPageId,
        )
        for (const [field, name] of Object.entries(HANDLERS))
            if (resource[field] && resource[field] !== name)
                fail(
                    'Conflict',
                    'This subscription resource already has other access services',
                )
        const old = one(S + 'PublicSubscriptionBinding', {
            subscriptionResourceId: p.subscriptionResourceId,
        })
        if (
            old &&
            (old.siteId !== p.siteId ||
                old.targetRecordEntityName !== target.targetRecordEntityName ||
                old.targetRecordId !== target.targetRecordId)
        )
            fail('Conflict', 'A bound subscription resource keeps its scope')
        if (!old)
            create(S + 'PublicSubscriptionBinding', {
                subscriptionResourceId: p.subscriptionResourceId,
                siteId: p.siteId,
                ...target,
                createdDate: now(),
                revision: 1,
            })
        update(resource, HANDLERS)
        audit(
            p.siteId,
            scopeList(target),
            'subscription-resource',
            p.subscriptionResourceId,
            'bind-subscription',
            p.reason || 'Subscription resource bound',
            null,
            1,
        )
        return { subscriptionResourceId: p.subscriptionResourceId }
    }
    methods.findSubscriptionBindings = (p) => {
        site(p.siteId, true)
        return {
            bindingList: rows(S + 'PublicSubscriptionBinding', {
                siteId: p.siteId,
            }).map((b) => ({
                ...pick(
                    b,
                    'subscriptionResourceId createdDate',
                ),
                ...targetView(b),
                description:
                    one(SUB + 'SubscriptionResource', {
                        subscriptionResourceId: b.subscriptionResourceId,
                    })?.description || '',
            })),
        }
    }
    /* The member's own grants on a site, for the memberships view. */
    function memberEntitlements(siteId, partyId) {
        if (!partyId) return []
        return Array.from(
            find(S + 'PublicAccessGrant', { siteId, partyId })
                .orderBy('-thruDate,publicAccessGrantId')
                .limit(50)
                .list(),
        ).map((g) => ({
            ...pick(g, 'fromDate thruDate'),
            ...targetView(g),
            sourceType: core.grantSource(g),
            active: grantActive(g),
            name:
                scopeList(g)
                    ? one('mantle.marketing.contact.ContactList', {
                          contactListId: scopeList(g),
                      })?.contactListName || ''
                    : one(S + 'PublicSite', { siteId })?.name || '',
        }))
    }
    /* The subscription resource handlers (EntitlementServices.xml). Each subscription period has its own grant, so
       renewal adds the next period and revoking one never touches a manual grant or another period. A replayed
       init or renew updates the same row and leaves a revocation in place; only restore lifts it. A resource with
       these handlers but no binding is logged and skipped, so order fulfillment does not fail. */
    function applySubscription(action, subscriptionId) {
        const was = ec.artifactExecution.disableAuthz()
        try {
            const sub = one(SUB + 'Subscription', { subscriptionId })
            if (!sub) missing()
            const binding = one(S + 'PublicSubscriptionBinding', {
                subscriptionResourceId: sub.subscriptionResourceId,
            })
            if (!binding) {
                ec.logger.error(
                    'Forum access handler ' +
                        action +
                        ' found no site binding for subscription ' +
                        subscriptionId,
                )
                return
            }
            const key = {
                partyId: sub.subscriberPartyId,
                siteId: binding.siteId,
                targetRecordEntityName: binding.targetRecordEntityName,
                targetRecordId: binding.targetRecordId,
                sourceKindCode: 'subscription',
                subscriptionId,
            }
            const old = one(S + 'PublicAccessGrant', key, true)
            let g = old
            if (['init', 'renew', 'restore'].includes(action)) {
                const fields = {
                    fromDate: sub.fromDate,
                    thruDate: sub.thruDate,
                    ...(action === 'restore' ? { revokedDate: null } : {}),
                    revision: Number(old?.revision || 0) + 1,
                }
                g = old
                    ? update(old, fields)
                    : create(S + 'PublicAccessGrant', {
                          publicAccessGrantId: seqId(S + 'PublicAccessGrant'),
                          createdDate: now(),
                          reason: 'Subscription',
                          ...key,
                          ...fields,
                      })
            } else if (old && !old.revokedDate)
                update(old, {
                    revokedDate: now(),
                    revision: Number(old.revision || 1) + 1,
                })
            if (!g) return
            systemAudit(
                binding.siteId,
                scopeList(binding),
                'grant',
                g.publicAccessGrantId,
                'subscription-' + action,
                'Subscription ' + action,
                null,
            )
            bump(binding.siteId)
        } finally {
            if (!was) ec.artifactExecution.enableAuthz()
        }
    }
    /* ---- Support and discussion links (design §13.2-13.4) ---- */
    const activeLinks = (fields) =>
        rows(S + 'PublicDiscussionLink', { ...fields, detachedDate: null })
    /* A product is public on a site only while the site's Shop mount sells it: the store the enabled `shop` mount targets,
       where Commerce P3's resolver answers it public now (its publication row or its virtual's, sellable, in the store's
       view tree; impl-shop P3, F28). */
    function productPublic(siteId, productId) {
        const mount = rows(S + 'PublicSiteApp', { siteId, appCode: 'shop' }).find(
            (row) => row.disabled !== 'Y' && !!row.targetId,
        )
        const store = mount
            ? one('mantle.product.store.ProductStore', {
                  productStoreId: mount.targetId,
              })
            : null
        if (!store) return false
        const found = ec.resource
            .script(
                'component://mr-mantle/service/mantle/product/StoreMerchandising.js',
            )
            .resolve(store, [productId], millis(now()), siteId)[0]
        return !!found && found.isPublic
    }
    /* Whether a product is the site's: its Shop mount's store carries it (published or not). A link's card shows a
       moderator only such a product, and a reader only one the Shop sells now (productPublic). */
    function siteProduct(siteId, productId) {
        const mount = rows(S + 'PublicSiteApp', { siteId, appCode: 'shop' }).find(
            (row) => row.disabled !== 'Y' && !!row.targetId,
        )
        // a row of the store and product not ended: the key is dated, so a find-one by the two found no row or failed on
        // several (plans/archive/Data-Model-Review.md, fault B3)
        return (
            !!mount &&
            rows('mantle.product.store.ProductStoreProduct', {
                productStoreId: mount.targetId,
                productId,
            }).some((row) => !row.thruDate || millis(row.thruDate) > millis(now()))
        )
    }
    /* Whether a wiki page is the site's: of its publishing space, or of a space the caller administers. */
    function siteArticle(siteId, page) {
        if (!page) return false
        if (
            page.wikiSpaceId ===
            one(S + 'PublicSite', { siteId })?.publishingWikiSpaceId
        )
            return true
        return !!ec.service
            .sync()
            .throwOnError(true)
            .name('org.moqui.resource.WikiServices.get#WikiPageAccess')
            .parameters({ wikiSpaceId: page.wikiSpaceId })
            .call()?.canAdmin
    }
    /* Internal staff who moderate the topic: the only people who see or make case links. */
    const caseStaff = (a) => a.canModerate && internalParty(me())
    /* A linked case the caller finds (RequestScope.js visible), or null: who moderates the topic need not see the case. */
    function seenCase(requestId) {
        const request = one('mantle.request.Request', { requestId })
        return request &&
            ec.resource.script('component://mr-mantle/service/mantle/request/RequestScope.js').visible(request)
            ? request
            : null
    }
    methods.getTopicLinks = (p) => {
        const { t, a } = topic(p.rootCommEventId, p.siteId, false, true)
        // A record's conversation is its record's: it has no product, article or case link, and none is made from it.
        if (t.kindCode === 'record')
            return {
                linkList: [],
                capabilities: {
                    canCreateCase: false,
                    canReplyFromCase: false,
                    canLinkDiscussion: false,
                    canDraftArticle: false,
                },
            }
        const staffView = caseStaff(a)
        const cards = []
        let caseFound = false
        for (const link of activeLinks({
            siteId: p.siteId,
            rootCommEventId: p.rootCommEventId,
        })) {
            if (link.sourceKindCode === 'product') {
                // what is linked is shown only while it is the site's (SEC-PFS-91), to readers only while sold
                const published = productPublic(p.siteId, link.recordId)
                if (
                    !published &&
                    !(a.canModerate && siteProduct(p.siteId, link.recordId))
                )
                    continue
                cards.push({
                    linkId: link.publicDiscussionLinkId,
                    sourceType: 'product',
                    sourceId: link.recordId,
                    title:
                        one('mantle.product.Product', {
                            productId: link.recordId,
                        })?.productName || '',
                    published,
                })
            } else if (
                link.sourceKindCode === 'article' ||
                link.sourceKindCode === 'article-source'
            ) {
                const page = one('moqui.resource.wiki.WikiPage', {
                    wikiPageId: link.recordId,
                })
                const published = articleReadable(p.siteId, link.recordId, me())
                if (
                    !page ||
                    (!published && !(a.canModerate && siteArticle(p.siteId, page)))
                )
                    continue
                cards.push({
                    linkId: link.publicDiscussionLinkId,
                    sourceType: 'article',
                    sourceId: link.recordId,
                    title: page.pagePath || '',
                    published,
                })
            } else if (
                ['issue', 'mergeRequest', 'release'].includes(link.sourceKindCode)
            ) {
                // a record of another app that the topic discusses, or became (an issue made from the topic): its
                // card when the caller may read it, by that app's rule
                const card = core.scopeAnswer('linkCard', link)
                if (card)
                    cards.push({
                        linkId: link.publicDiscussionLinkId,
                        sourceType: link.sourceKindCode,
                        title: card.title,
                        path: card.path,
                    })
            } else if (link.sourceKindCode === 'case' && staffView) {
                const request = seenCase(link.recordId)
                caseFound ||= !!request
                cards.push({
                    linkId: link.publicDiscussionLinkId,
                    sourceType: 'case',
                    ...(request
                        ? {
                              sourceId: link.recordId,
                              title: request.requestName || '',
                              statusId: request.statusId,
                          }
                        : { title: ec.l10n.localize('Case') }),
                })
            }
        }
        const s = one(S + 'PublicSite', { siteId: p.siteId })
        return {
            linkList: cards,
            capabilities: {
                canCreateCase: staffView,
                // a reply is taken from a linked case the caller finds (previewCaseReply)
                canReplyFromCase: staffView && a.canReply && caseFound,
                canLinkDiscussion: a.isOwner || isOperator(a.site),
                canDraftArticle: staffView && !!s?.publishingWikiSpaceId,
            },
        }
    }
    /* The selected posts with author and post number: plain text for a private case comment, sanitized HTML for
       an article draft. */
    function selectedText(t, postIds, html) {
        if (!postIds?.length) invalid('Select at least one post')
        const parts = []
        for (const postId of postIds) {
            const st = one(F + 'ForumPostState', {
                communicationEventId: postId,
            })
            const event = one(E + 'CommunicationEvent', {
                communicationEventId: postId,
            })
            if (
                !st ||
                !event ||
                st.rootCommEventId !== t.rootCommEventId ||
                st.statusId !== 'FpsApproved'
            )
                invalid('Only visible posts of this topic can be selected')
            const author =
                one(S + 'PublicSiteProfile', {
                    siteId: t.siteId,
                    partyId: event.fromPartyId,
                })?.handle || 'member'
            parts.push(
                html
                    ? '<blockquote><p>' +
                          author +
                          ' · post ' +
                          st.ordinal +
                          '</p>' +
                          core.memberHtml(event.body || '', t.siteId) +
                          '</blockquote>'
                    : author +
                          ' · post ' +
                          st.ordinal +
                          ':\n' +
                          plainText(event.body || ''),
            )
        }
        return parts.join(html ? '\n' : '\n\n')
    }
    /* A service call that turns message errors into a refusal naming the first error. */
    function serviceCall(name, input, kind = 'Conflict') {
        const out = ec.service.sync().name(name).parameters(input).call()
        if (ec.message.hasError()) {
            const message = ec.message.getErrorsString()
            ec.message.clearErrors()
            fail(kind, message.split('\n')[0])
        }
        return out
    }
    /* The queue staff name for a topic's case: one of the site's organization, or of an organization they work for. */
    function requireQueue(siteId, requestCategoryId) {
        const category = one('mantle.request.RequestCategory', {
            requestCategoryId,
        })
        const owner = category?.ownerPartyId
        if (category && !owner) return
        const scope = ec.resource.script(
            'component://mr-mantle/service/mantle/facility/FacilityScope.js',
        )
        const siteOwner = one('mantle.public.PublicSite', { siteId })?.ownerPartyId
        if (!owner || (owner !== siteOwner && !scope.owns(scope.requestScope(), owner)))
            invalid(
                "Choose a support queue of this site's organization, or of one you work for",
            )
    }
    methods.createCaseFromTopic = (p) =>
        receipt(p, 'createCaseFromTopic', () => {
            const { t, event, a } = topic(p.rootCommEventId, p.siteId)
            if (!caseStaff(a))
                fail(
                    'Unauthorized',
                    'Internal staff who moderate this topic create cases',
                )
            if (!p.reason) invalid('A reason is required')
            const body = selectedText(t, p.postIds)
            // Customer Service's forum route (impl-customer-service P6, F12): the site and category's queue, type and
            // priority, a Submitted request on channel ScForum, a case when the poster is a customer it serves (or its
            // contact), else held for review; with no route the request is as before.
            const routed = ec.resource
                .script(
                    'component://mr-mantle/service/mantle/request/Channels.js',
                )
                .forumIntake({
                    siteId: p.siteId,
                    forumContactListId: event.contactListId,
                    posterPartyId: event.fromPartyId,
                })
            if (!routed.routed && p.requestCategoryId)
                requireQueue(p.siteId, p.requestCategoryId)
            const created = serviceCall(
                'mantle.request.RequestServices.create#Request',
                Object.assign(
                    {
                        requestTypeEnumId: 'RqtSupport',
                        requestName: String(
                            event.subject || 'Forum topic',
                        ).slice(0, 255),
                        description: p.reason,
                        requestCategoryId: p.requestCategoryId || null,
                        customerPartyId: event.fromPartyId,
                    },
                    routed.routed
                        ? {
                              requestTypeEnumId: routed.requestTypeEnumId,
                              requestCategoryId: routed.requestCategoryId,
                              priority: routed.priority,
                              statusId: routed.statusId,
                              salesChannelEnumId: routed.salesChannelEnumId,
                              customerPartyId: routed.customerPartyId,
                          }
                        : {},
                ),
            )
            // a poster who is no customer the queue's organization serves: held for review, not a case (F62)
            if (routed.held)
                ec.resource
                    .script(
                        'component://mr-mantle/service/mantle/request/Channels.js',
                    )
                    .noteHeld(created.requestId, routed.heldReason)
            // The selected public posts become one private comment; nothing of the case returns to the forum.
            serviceCall('mantle.request.RequestServices.add#RequestComment', {
                requestId: created.requestId,
                subject: 'From forum topic ' + t.rootCommEventId,
                body,
            })
            create('mantle.request.RequestCommEvent', {
                requestId: created.requestId,
                communicationEventId: t.rootCommEventId,
            })
            const linkId = seqId(S + 'PublicDiscussionLink')
            create(S + 'PublicDiscussionLink', {
                publicDiscussionLinkId: linkId,
                siteId: p.siteId,
                ...core.linkSource('case', created.requestId),
                rootCommEventId: t.rootCommEventId,
                gateCode: 'none',
                createdByPartyId: me(),
                createdDate: now(),
                revision: 1,
            })
            audit(
                p.siteId,
                event.contactListId,
                'topic',
                t.rootCommEventId,
                'create-case',
                p.reason,
                null,
                null,
            )
            return { requestId: created.requestId, linkId }
        })
    /* A public reply from a case: the CSR's own posting rights, the exact sanitized body and audience, and a hash
       binding the publish to what the preview showed. */
    function caseReply(p) {
        const { t, event, a } = topic(p.rootCommEventId, p.siteId)
        if (!caseStaff(a) || !a.canReply)
            fail(
                'Unauthorized',
                'Internal staff with posting rights reply from a case',
            )
        if (
            !activeLinks({
                siteId: p.siteId,
                rootCommEventId: t.rootCommEventId,
                sourceKindCode: 'case',
                recordId: p.requestId,
            }).length ||
            !seenCase(p.requestId)
        )
            missing()
        // Exactly what publishing produces: sanitized, then the community's word rules.
        const ruled = core.applyRules(
            p.siteId,
            event.contactListId,
            core.memberHtml(p.body || '', p.siteId),
        )
        if (ruled.block)
            invalid('This reply contains content the community does not allow')
        const body = ruled.body
        if (!body.trim()) invalid('The reply is empty')
        const c = one(F + 'ForumCategory', {
            contactListId: event.contactListId,
        })
        const list = one('mantle.marketing.contact.ContactList', {
            contactListId: event.contactListId,
        })
        return {
            body,
            audience:
                (list?.contactListName || 'Category') +
                ' · ' +
                core.wordOf('categoryVisibility', c.visibilityEnumId),
            previewHash: hash(
                [body, t.rootCommEventId, core.wordOf('categoryVisibility', c.visibilityEnumId), c.policyRevision].join(
                    '|',
                ),
            ),
        }
    }
    methods.previewCaseReply = (p) => caseReply(p)
    methods.publishCaseReply = (p) => {
        const r = caseReply(p)
        if (p.previewHash !== r.previewHash)
            fail(
                'Conflict',
                'The reply or its audience changed; preview it again',
            )
        const published = methods.publishPost({
            siteId: p.siteId,
            rootCommEventId: p.rootCommEventId,
            body: p.body,
            operationId: p.operationId,
        })
        // The public reply joins the case timeline; the case's private comments never join the topic.
        if (
            published.postId &&
            !one('mantle.request.RequestCommEvent', {
                requestId: p.requestId,
                communicationEventId: published.postId,
            })
        )
            create('mantle.request.RequestCommEvent', {
                requestId: p.requestId,
                communicationEventId: published.postId,
            })
        return published
    }
    methods.linkDiscussion = (p) =>
        receipt(p, 'linkDiscussion', () => {
            site(p.siteId, true)
            const { t, event } = topic(p.rootCommEventId, p.siteId)
            if (t.kindCode !== 'category') invalid('Link a category topic')
            if (!['product', 'article'].includes(p.sourceType))
                invalid('Link a product or an article')
            // only what is the site's own: a product its Shop sells, an article of its publishing space (or of a space
            // the caller administers); anything else answers as a missing one, so another organization's ids are not
            // probed
            if (
                p.sourceType === 'product' &&
                !productPublic(p.siteId, p.sourceId)
            )
                missing()
            if (
                p.sourceType === 'article' &&
                !siteArticle(
                    p.siteId,
                    one('moqui.resource.wiki.WikiPage', { wikiPageId: p.sourceId }),
                )
            )
                missing()
            // An article's comments follow the article unless the owner links it without a gate.
            const bound =
                p.sourceType === 'article' &&
                !!one(S + 'PublicSubscriptionBinding', {
                    siteId: p.siteId,
                    ...core.targetOf('article', p.sourceId),
                })
            // An article's comments follow the article unless the owner links a free one without a gate.
            const gate =
                p.sourceType === 'article' && (p.gate !== 'none' || bound)
                    ? 'narrow'
                    : 'none'
            const c = one(F + 'ForumCategory', {
                contactListId: event.contactListId,
            })
            // A paid article's discussion must not show its title in a public listing.
            if (
                p.sourceType === 'article' &&
                c.visibilityEnumId === 'FcvPublic' &&
                one(S + 'PublicSubscriptionBinding', {
                    siteId: p.siteId,
                    ...core.targetOf('article', p.sourceId),
                })
            )
                fail(
                    'Conflict',
                    'Discuss a paid article in a restricted category',
                )
            const existing = activeLinks({
                siteId: p.siteId,
                sourceKindCode: p.sourceType,
                recordId: p.sourceId,
            })[0]
            if (existing) {
                if (existing.rootCommEventId !== t.rootCommEventId)
                    fail('Conflict', 'This source already has a discussion')
                return { linkId: existing.publicDiscussionLinkId }
            }
            const linkId = seqId(S + 'PublicDiscussionLink')
            create(S + 'PublicDiscussionLink', {
                publicDiscussionLinkId: linkId,
                siteId: p.siteId,
                ...core.linkSource(p.sourceType, p.sourceId),
                rootCommEventId: t.rootCommEventId,
                gateCode: gate,
                createdByPartyId: me(),
                createdDate: now(),
                revision: 1,
            })
            if (
                p.sourceType === 'product' &&
                !one(E + 'CommunicationEventProduct', {
                    communicationEventId: t.rootCommEventId,
                    productId: p.sourceId,
                })
            )
                create(E + 'CommunicationEventProduct', {
                    communicationEventId: t.rootCommEventId,
                    productId: p.sourceId,
                })
            audit(
                p.siteId,
                event.contactListId,
                'topic',
                t.rootCommEventId,
                'link-' + p.sourceType,
                p.reason || 'Discussion linked',
                null,
                1,
            )
            bump(p.siteId)
            return { linkId }
        })
    methods.detachDiscussion = (p) => {
        site(p.siteId, true)
        const link = one(
            S + 'PublicDiscussionLink',
            { siteId: p.siteId, publicDiscussionLinkId: p.linkId },
            true,
        )
        if (!link || link.detachedDate) missing()
        if (p.confirmAudience !== true)
            invalid(
                'Detaching opens the discussion to its category audience: confirm the audience',
            )
        if (!p.reason) invalid('A reason is required')
        update(link, {
            detachedDate: now(),
            revision: Number(link.revision || 1) + 1,
        })
        audit(
            p.siteId,
            null,
            'topic',
            link.rootCommEventId,
            'detach-' + link.sourceKindCode,
            p.reason,
            null,
            null,
        )
        bump(p.siteId)
        return { linkId: link.publicDiscussionLinkId }
    }
    /* An editorial draft in the site's publishing wiki space: the wiki checks the staff member's own space access,
       the page has no published version, and a named internal reviewer is asked to review it. */
    methods.draftArticleFromTopic = (p) =>
        receipt(p, 'draftArticleFromTopic', () => {
            const s = one(S + 'PublicSite', { siteId: p.siteId })
            const { t, event, a } = topic(p.rootCommEventId, p.siteId)
            if (!caseStaff(a))
                fail(
                    'Unauthorized',
                    'Internal staff who moderate this topic draft articles',
                )
            if (!s?.publishingWikiSpaceId)
                fail('Conflict', 'This site has no publishing space')
            const reviewer = p.reviewerUsername
                ? one('moqui.security.UserAccount', {
                      username: p.reviewerUsername,
                  })
                : null
            if (!reviewer || !internalParty(reviewer.partyId))
                invalid('Name an internal reviewer')
            // A page name (update#WikiPage): in NFC, letters, digits and combining marks (after a letter or digit) of any
            // script, spaces and . , ' - _ : ( ) ! ? only; at most 120 characters and 240 bytes in UTF-8, by whole characters.
            const titleChars = Array.from(
                String(p.title || event.subject || 'Article')
                    .normalize('NFC')
                    .replace(/[^\p{L}\p{M}\p{Nd}_.\-,':()!? ]+/gu, ' ')
                    .replace(/(^|[^\p{L}\p{M}\p{Nd}])\p{M}+/gu, '$1')
                    .replace(/\s+/g, ' ')
                    .trim(),
            ).slice(0, 120)
            while (
                encodeURIComponent(titleChars.join('')).replace(
                    /%[0-9A-F]{2}/g,
                    '_',
                ).length > 240
            )
                titleChars.pop()
            const title = titleChars.join('').trim()
            if (!title || title === '.' || title === '..')
                invalid('A title is required')
            // A draft is a new page: a page of that title (perhaps a published article) is never overwritten.
            if (
                one('moqui.resource.wiki.WikiPage', {
                    wikiSpaceId: s.publishingWikiSpaceId,
                    pagePath: title,
                })
            )
                fail(
                    'Conflict',
                    'A page with that title already exists; choose another title',
                )
            const page = serviceCall(
                'org.moqui.resource.WikiServices.update#WikiPage',
                {
                    wikiSpaceId: s.publishingWikiSpaceId,
                    pageName: title,
                    wikiType: 'html',
                    pageText:
                        '<p>Drafted from a community discussion.</p>\n' +
                        selectedText(t, p.postIds, true),
                    versionNote: 'Draft from forum topic ' + t.rootCommEventId,
                },
                'Unauthorized',
            )
            serviceCall(
                'org.moqui.resource.WikiServices.request#WikiPageReview',
                {
                    wikiPageId: page.wikiPageId,
                    reviewerUserId: reviewer.userId,
                    note: p.reason || 'Article drafted from a forum discussion',
                },
                'Unauthorized',
            )
            const linkId = seqId(S + 'PublicDiscussionLink')
            // The topic is the article's source, not its comment thread: a provenance link, no gate, and the article
            // can still get its own discussion.
            create(S + 'PublicDiscussionLink', {
                publicDiscussionLinkId: linkId,
                siteId: p.siteId,
                ...core.linkSource('article-source', page.wikiPageId),
                rootCommEventId: t.rootCommEventId,
                gateCode: 'none',
                createdByPartyId: me(),
                createdDate: now(),
                revision: 1,
            })
            audit(
                p.siteId,
                event.contactListId,
                'topic',
                t.rootCommEventId,
                'draft-article',
                p.reason || 'Article drafted',
                null,
                null,
            )
            return { wikiPageId: page.wikiPageId, linkId }
        })
    /* Whether a party holds a current grant for the site, or for a category that qualifies its source, which lets them
       join a site whose registration is closed. */
    const hasSiteGrant = (siteId, partyId) =>
        !!partyId &&
        rows(S + 'PublicAccessGrant', { siteId, partyId }).some(
            (g) =>
                grantActive(g) &&
                (core.targetKind(g) === 'site' ||
                    (scopeList(g) &&
                        String(
                            one(F + 'ForumCategory', {
                                contactListId: scopeList(g),
                            })?.qualifyingSources || 'manual',
                        )
                            .split(',')
                            .includes(core.grantSource(g)))),
        )
    return { applySubscription, memberEntitlements, hasSiteGrant }
}
