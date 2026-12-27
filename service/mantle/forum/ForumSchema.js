/* CC0 plus patent grant. */
;({
    findSites: {
        service: 'mantle.public.SiteServices.find#Sites',
        fields: ['siteId', 'limit', 'cursor'],
    },
    createSite: {
        service: 'mantle.public.SiteServices.create#Site',
        fields: ['name', 'ownerPartyId', 'ownerOrganizationId', 'locale', 'timeZone'],
    },
    updateSite: {
        service: 'mantle.public.SiteServices.update#Site',
        fields: [
            'siteId',
            'expectedRevision',
            'name',
            'ownerOrganizationId',
            'locale',
            'timeZone',
            'state',
            'subscriptionUrl',
            'publishingWikiSpaceId',
        ],
    },
    getMembership: {
        service: 'mantle.public.SiteServices.get#Membership',
        fields: ['siteId'],
    },
    joinSite: {
        service: 'mantle.public.SiteServices.join#Site',
        fields: ['siteId'],
    },
    leaveSite: {
        service: 'mantle.public.SiteServices.leave#Site',
        fields: ['siteId', 'expectedRevision'],
    },
    setMembership: {
        service: 'mantle.public.SiteServices.set#Membership',
        fields: [
            'siteId',
            'targetPartyId',
            'state',
            'expectedRevision',
            'reason',
        ],
    },
    setSiteRole: {
        service: 'mantle.public.SiteServices.set#SiteRole',
        fields: [
            'siteId',
            'targetPartyId',
            'role',
            'expectedRevision',
            'reason',
        ],
    },
    findMembers: {
        service: 'mantle.public.SiteServices.find#Members',
        fields: ['siteId', 'limit', 'cursor'],
    },
    storeProfile: {
        service: 'mantle.public.SiteServices.store#Profile',
        fields: [
            'siteId',
            'handle',
            'displayName',
            'avatarId',
            'bio',
            'discoverability',
            'locale',
            'timeZone',
            'expectedRevision',
        ],
    },
    getProfile: {
        service: 'mantle.public.SiteServices.get#Profile',
        fields: ['siteId', 'handle'],
    },
    getSitePage: {
        service: 'mantle.public.SiteServices.get#SitePage',
        fields: ['siteId', 'pageRole'],
    },
    checkReadiness: {
        service: 'mantle.public.SiteServices.check#Readiness',
        fields: ['siteId'],
    },
    storeMounts: {
        service: 'mantle.public.SiteServices.store#Mounts',
        fields: ['siteId', 'mounts', 'hosts', 'expectedRevision'],
    },
    updateMembershipPolicy: {
        service: 'mantle.public.SiteServices.update#MembershipPolicy',
        fields: [
            'siteId',
            'registrationMode',
            'approvalRequired',
            'expectedRevision',
        ],
    },
    createInvitation: {
        service: 'mantle.public.SiteServices.create#Invitation',
        fields: ['siteId', 'emailAddress', 'expireDate', 'operationId'],
    },
    inspectInvitation: {
        service: 'mantle.public.SiteServices.inspect#Invitation',
        fields: ['siteId', 'token', 'emailAddress'],
    },
    redeemInvitation: {
        service: 'mantle.public.SiteServices.redeem#Invitation',
        fields: ['siteId', 'token'],
    },
    revokeInvitation: {
        service: 'mantle.public.SiteServices.revoke#Invitation',
        fields: ['siteId', 'invitationId'],
    },
    findCategories: {
        service: 'mantle.forum.ForumServices.find#Categories',
        fields: ['siteId', 'limit', 'cursor', 'scopeContactListId'],
    },
    getCategory: {
        service: 'mantle.forum.ForumServices.get#Category',
        fields: ['siteId', 'contactListId'],
    },
    storeCategory: {
        service: 'mantle.forum.ForumServices.store#Category',
        fields: [
            'siteId',
            'contactListId',
            'parentContactListId',
            'name',
            'slug',
            'sequenceNum',
            'rules',
            'expectedRevision',
            'confirmAudience',
            'operationId',
            'mode',
        ],
    },
    previewCategoryAccess: {
        service: 'mantle.forum.ForumServices.preview#CategoryAccess',
        fields: ['siteId', 'contactListId', 'visibility', 'qualifyingSources'],
    },
    setCategoryAccess: {
        service: 'mantle.forum.ForumServices.set#CategoryAccess',
        fields: [
            'siteId',
            'contactListId',
            'visibility',
            'publicationState',
            'expectedRevision',
            'confirm',
            'qualifyingSources',
        ],
    },
    findTopics: {
        service: 'mantle.forum.ForumServices.find#Topics',
        fields: [
            'siteId',
            'contactListId',
            'query',
            'limit',
            'cursor',
            'view',
            'authorHandle',
            'tag',
            'solved',
            'period',
            'scopeContactListId',
        ],
    },
    getTopic: {
        service: 'mantle.forum.ForumServices.get#Topic',
        fields: ['siteId', 'rootCommEventId', 'scopeContactListId'],
    },
    getPosts: {
        service: 'mantle.forum.ForumServices.get#Posts',
        fields: [
            'siteId',
            'rootCommEventId',
            'limit',
            'cursor',
            'before',
            'after',
            'around',
            'showHeld',
        ],
    },
    searchForum: {
        service: 'mantle.forum.ForumServices.search#Forum',
        fields: [
            'siteId',
            'contactListId',
            'query',
            'limit',
            'cursor',
            'scope',
            'scopeContactListId',
        ],
    },
    storeDraft: {
        service: 'mantle.forum.ForumServices.store#Draft',
        fields: [
            'siteId',
            'draftId',
            'mode',
            'contactListId',
            'rootCommEventId',
            'parentCommEventId',
            'title',
            'body',
            'expectedRevision',
            'postId',
            'postRevision',
            'tags',
            'poll',
            'sourceFormat',
        ],
    },
    findDrafts: {
        service: 'mantle.forum.ForumServices.find#Drafts',
        fields: ['siteId', 'limit', 'cursor'],
    },
    discardDraft: {
        service: 'mantle.forum.ForumServices.discard#Draft',
        fields: ['siteId', 'draftId', 'expectedRevision'],
    },
    previewPost: {
        service: 'mantle.forum.ForumServices.preview#Post',
        fields: ['siteId', 'body', 'sourceFormat'],
    },
    publishPost: {
        service: 'mantle.forum.ForumServices.publish#Post',
        fields: [
            'siteId',
            'contactListId',
            'rootCommEventId',
            'parentCommEventId',
            'title',
            'body',
            'operationId',
            'attachmentIds',
            'draftId',
            'tags',
            'poll',
            'sourceFormat',
            'ownersOnly',
        ],
    },
    updatePost: {
        service: 'mantle.forum.ForumServices.update#Post',
        fields: [
            'siteId',
            'postId',
            'body',
            'expectedRevision',
            'reason',
            'draftId',
            'attachmentIds',
            'sourceFormat',
            'hideHistory',
        ],
    },
    markRead: {
        service: 'mantle.forum.ForumServices.mark#Read',
        fields: [
            'siteId',
            'rootCommEventId',
            'ordinal',
            'expectedRevision',
            'markUnread',
            'renderedPostIds',
            'jump',
        ],
    },
    flagPost: {
        service: 'mantle.forum.ModerationServices.flag#Post',
        fields: ['siteId', 'postId', 'reason', 'operationId'],
    },
    findReviews: {
        service: 'mantle.forum.ModerationServices.find#Reviews',
        fields: [
            'siteId',
            'contactListId',
            'limit',
            'cursor',
            'scopeContactListId',
        ],
    },
    getReview: {
        service: 'mantle.forum.ModerationServices.get#Review',
        fields: ['siteId', 'reviewId'],
    },
    claimReview: {
        service: 'mantle.forum.ModerationServices.claim#Review',
        fields: ['siteId', 'reviewId', 'expectedRevision'],
    },
    decideReview: {
        service: 'mantle.forum.ModerationServices.decide#Review',
        fields: [
            'siteId',
            'reviewId',
            'expectedRevision',
            'decision',
            'reason',
        ],
    },
    applyTopicAction: {
        service: 'mantle.forum.ModerationServices.apply#TopicAction',
        fields: [
            'siteId',
            'rootCommEventId',
            'action',
            'title',
            'expectedRevision',
            'reason',
            'targetContactListId',
            'confirmAudience',
            'expectedGeneration',
            'postId',
            'active',
            'postIds',
            'targetRootCommEventId',
            'slowIntervalSeconds',
            'timerAction',
            'dueDate',
        ],
    },
    findActions: {
        service: 'mantle.forum.ModerationServices.find#Actions',
        fields: [
            'siteId',
            'contactListId',
            'limit',
            'cursor',
            'scopeContactListId',
        ],
    },
    setSanction: {
        service: 'mantle.forum.ModerationServices.set#Sanction',
        fields: [
            'siteId',
            'contactListId',
            'targetPartyId',
            'kind',
            'thruDate',
            'reason',
            'operationId',
        ],
    },
    getMember: {
        service: 'mantle.forum.ModerationServices.get#Member',
        fields: ['siteId', 'contactListId', 'targetPartyId'],
    },
    getPreferences: {
        service: 'mantle.forum.DeliveryServices.get#Preferences',
        fields: ['siteId', 'scopeType', 'scopeId'],
    },
    setPreferences: {
        service: 'mantle.forum.DeliveryServices.set#Preferences',
        fields: [
            'siteId',
            'scopeType',
            'scopeId',
            'watchLevel',
            'emailMode',
            'expectedRevision',
            'digestPeriod',
            'includeOwn',
            'clearWatch',
            'clearEmail',
        ],
    },
    findDeliveries: {
        service: 'mantle.forum.DeliveryServices.find#Deliveries',
        fields: ['siteId', 'limit', 'cursor'],
    },
    storeMailSettings: {
        service: 'mantle.forum.DeliveryServices.store#MailSettings',
        fields: [
            'siteId',
            'senderAddress',
            'senderName',
            'templateId',
            'expectedRevision',
        ],
    },
    inspectOptOut: {
        service: 'mantle.forum.DeliveryServices.inspect#OptOut',
        fields: ['siteId', 'token'],
    },
    applyOptOut: {
        service: 'mantle.forum.DeliveryServices.apply#OptOut',
        fields: ['siteId', 'token', 'scopeType'],
    },
    getHealth: {
        service: 'mantle.forum.OperationServices.get#Health',
        fields: ['siteId', 'cursor', 'limit'],
    },
    stageAttachment: {
        service: 'mantle.forum.ForumServices.stage#Attachment',
        fields: [
            'siteId',
            'contactListId',
            'draftId',
            'file',
            'altText',
            'purpose',
            'rootCommEventId',
            'repositoryId',
        ],
    },
    removeStagedAttachment: {
        service: 'mantle.forum.ForumServices.remove#StagedAttachment',
        fields: ['siteId', 'attachmentId'],
    },
    getAttachment: {
        service: 'mantle.forum.ForumServices.get#Attachment',
        fields: ['siteId', 'attachmentId', 'variant'],
    },
    findNotifications: {
        service: 'mantle.forum.DeliveryServices.find#Notifications',
        fields: ['siteId', 'cursor', 'limit', 'view'],
    },
    markNotifications: {
        service: 'mantle.forum.DeliveryServices.mark#Notifications',
        fields: ['siteId', 'deliveryIds', 'all'],
    },
    storePolicy: {
        service: 'mantle.forum.ModerationServices.store#Policy',
        fields: ['siteId', 'config', 'expectedRevision', 'reason'],
    },
    getPolicy: {
        service: 'mantle.forum.ModerationServices.get#Policy',
        fields: ['siteId'],
    },
    getSiteInfo: {
        service: 'mantle.public.SiteServices.get#SiteInfo',
        fields: ['siteId', 'hostname'],
    },
    getDraft: {
        service: 'mantle.forum.ForumServices.get#Draft',
        fields: ['siteId', 'draftId'],
    },
    joinCategory: {
        service: 'mantle.forum.ForumServices.join#Category',
        fields: ['siteId', 'contactListId'],
    },
    leaveCategory: {
        service: 'mantle.forum.ForumServices.leave#Category',
        fields: ['siteId', 'contactListId'],
    },
    findCategoryMembers: {
        service: 'mantle.forum.ForumServices.find#CategoryMembers',
        fields: ['siteId', 'contactListId', 'cursor', 'limit'],
    },
    setCategoryMember: {
        service: 'mantle.forum.ForumServices.set#CategoryMember',
        fields: [
            'siteId',
            'contactListId',
            'contactListPartyId',
            'targetPartyId',
            'state',
            'roleTypeId',
            'expectedRevision',
            'reason',
        ],
    },
    bindMailbox: {
        service: 'mantle.forum.ForumServices.bind#Mailbox',
        fields: ['siteId', 'contactListId', 'operationId', 'confirm'],
    },
    findRuns: {
        service: 'mantle.forum.OperationServices.find#Runs',
        fields: ['siteId', 'cursor', 'limit'],
    },
    publishSitePage: {
        service: 'mantle.public.SiteServices.publish#SitePage',
        fields: [
            'siteId',
            'pageRole',
            'wikiPageId',
            'versionName',
            'expectedRevision',
        ],
    },
    getFeed: {
        service: 'mantle.forum.ForumServices.get#Feed',
        fields: ['siteId', 'format', 'scopeContactListId'],
    },
    getPostLocation: {
        service: 'mantle.forum.ForumServices.get#PostLocation',
        fields: ['siteId', 'postId'],
    },
    getEditablePost: {
        service: 'mantle.forum.ForumServices.get#EditablePost',
        fields: ['siteId', 'postId'],
    },
    previewTopicAction: {
        service: 'mantle.forum.ModerationServices.preview#TopicAction',
        fields: [
            'siteId',
            'rootCommEventId',
            'targetContactListId',
            'action',
            'postIds',
            'targetRootCommEventId',
        ],
    },
    resolveDelivery: {
        service: 'mantle.forum.DeliveryServices.resolve#Delivery',
        fields: [
            'siteId',
            'deliveryId',
            'expectedRevision',
            'decision',
            'reason',
        ],
    },
    addReviewNote: {
        service: 'mantle.forum.ModerationServices.add#ReviewNote',
        fields: ['siteId', 'reviewId', 'body', 'operationId'],
    },
    manageRun: {
        service: 'mantle.forum.OperationServices.manage#Run',
        fields: ['siteId', 'runId', 'action', 'reason'],
    },
    endSanction: {
        service: 'mantle.forum.ModerationServices.end#Sanction',
        fields: ['siteId', 'sanctionId', 'expectedRevision', 'reason'],
    },
    findTags: {
        service: 'mantle.forum.ForumServices.find#Tags',
        fields: ['siteId', 'query', 'limit', 'cursor', 'scopeContactListId'],
    },
    storeTag: {
        service: 'mantle.forum.ForumServices.store#Tag',
        fields: [
            'siteId',
            'tagId',
            'name',
            'description',
            'allowedCategories',
            'expectedRevision',
            'reason',
            'operationId',
        ],
    },
    mergeTag: {
        service: 'mantle.forum.ForumServices.merge#Tag',
        fields: [
            'siteId',
            'tagId',
            'targetTagId',
            'expectedRevision',
            'reason',
            'operationId',
        ],
    },
    setReaction: {
        service: 'mantle.forum.ForumServices.set#Reaction',
        fields: ['siteId', 'postId', 'reactionKey', 'active'],
    },
    acceptAnswer: {
        service: 'mantle.forum.ForumServices.accept#Answer',
        fields: [
            'siteId',
            'rootCommEventId',
            'postId',
            'expectedRevision',
            'reason',
        ],
    },
    getPoll: {
        service: 'mantle.forum.ForumServices.get#Poll',
        fields: ['siteId', 'pollId'],
    },
    votePoll: {
        service: 'mantle.forum.ForumServices.vote#Poll',
        fields: ['siteId', 'pollId', 'optionIds'],
    },
    storeBookmark: {
        service: 'mantle.forum.ForumServices.store#Bookmark',
        fields: [
            'siteId',
            'bookmarkId',
            'postId',
            'note',
            'remindDate',
            'expectedRevision',
        ],
    },
    removeBookmark: {
        service: 'mantle.forum.ForumServices.remove#Bookmark',
        fields: ['siteId', 'bookmarkId'],
    },
    findBookmarks: {
        service: 'mantle.forum.ForumServices.find#Bookmarks',
        fields: ['siteId', 'limit', 'cursor'],
    },
    getPostHistory: {
        service: 'mantle.forum.ForumServices.get#PostHistory',
        fields: ['siteId', 'postId'],
    },
    comparePostRevisions: {
        service: 'mantle.forum.ForumServices.compare#PostRevisions',
        fields: ['siteId', 'postId', 'fromRevision', 'toRevision'],
    },
    restorePostRevision: {
        service: 'mantle.forum.ForumServices.restore#PostRevision',
        fields: [
            'siteId',
            'postId',
            'revision',
            'expectedRevision',
            'reason',
            'hideHistory',
        ],
    },
    setPostHistory: {
        service: 'mantle.forum.ForumServices.set#PostHistory',
        fields: ['siteId', 'postId', 'history', 'reason'],
    },
    releaseHeldMessage: {
        service: 'mantle.forum.ForumServices.release#HeldMessage',
        fields: ['siteId', 'postId', 'expectedRevision'],
    },
    deletePost: {
        service: 'mantle.forum.ForumServices.delete#Post',
        fields: ['siteId', 'postId', 'expectedRevision', 'reason'],
    },
    storeRule: {
        service: 'mantle.forum.ModerationServices.store#Rule',
        fields: [
            'siteId',
            'ruleId',
            'contactListId',
            'ruleType',
            'pattern',
            'action',
            'active',
            'sequenceNum',
            'expectedRevision',
            'reason',
            'operationId',
        ],
    },
    findRules: {
        service: 'mantle.forum.ModerationServices.find#Rules',
        fields: ['siteId'],
    },
    testRule: {
        service: 'mantle.forum.ModerationServices.test#Rule',
        fields: ['siteId', 'ruleType', 'pattern', 'body'],
    },
    setTrust: {
        service: 'mantle.forum.ModerationServices.set#Trust',
        fields: [
            'siteId',
            'targetPartyId',
            'trustLevel',
            'locked',
            'reason',
            'expectedRevision',
        ],
    },
    decideReviews: {
        service: 'mantle.forum.ModerationServices.decide#Reviews',
        fields: ['siteId', 'reviewIds', 'decision', 'reason'],
    },
    appealReview: {
        service: 'mantle.forum.ModerationServices.appeal#Review',
        fields: ['siteId', 'reviewId', 'reason', 'operationId'],
    },
    findMyReviews: {
        service: 'mantle.forum.ModerationServices.find#MyReviews',
        fields: ['siteId'],
    },
    createConversation: {
        service: 'mantle.forum.ForumServices.create#Conversation',
        fields: [
            'siteId',
            'participantHandles',
            'title',
            'body',
            'attachmentIds',
            'operationId',
        ],
    },
    findConversations: {
        service: 'mantle.forum.ForumServices.find#Conversations',
        fields: ['siteId', 'view', 'limit', 'cursor'],
    },
    updateParticipants: {
        service: 'mantle.forum.ForumServices.update#Participants',
        fields: [
            'siteId',
            'rootCommEventId',
            'participantHandles',
            'targetHandles',
            'ownerHandles',
            'confirm',
            'expectedRevision',
        ],
    },
    setConversationState: {
        service: 'mantle.forum.ForumServices.set#ConversationState',
        fields: ['siteId', 'rootCommEventId', 'action'],
    },
    setMemberPreference: {
        service: 'mantle.forum.ForumServices.set#MemberPreference',
        fields: ['siteId', 'targetHandle', 'preference', 'expireDate'],
    },
    escalateReview: {
        service: 'mantle.forum.ModerationServices.escalate#Review',
        fields: ['siteId', 'reviewId', 'reason', 'active'],
    },
    storeRoute: {
        service: 'mantle.forum.DeliveryServices.store#Route',
        fields: [
            'siteId',
            'routeId',
            'address',
            'contactListId',
            'active',
            'expectedRevision',
            'operationId',
        ],
    },
    findRoutes: {
        service: 'mantle.forum.DeliveryServices.find#Routes',
        fields: ['siteId'],
    },
    findInboundReceipts: {
        service: 'mantle.forum.DeliveryServices.find#InboundReceipts',
        fields: ['siteId', 'limit', 'cursor'],
    },
    testRoute: {
        service: 'mantle.forum.DeliveryServices.test#Route',
        fields: ['siteId', 'routeId'],
    },
    retryInbound: {
        service: 'mantle.forum.DeliveryServices.retry#Inbound',
        fields: ['siteId', 'receiptId'],
    },
    setAccessGrant: {
        service: 'mantle.public.SiteServices.set#AccessGrant',
        fields: [
            'siteId',
            'handle',
            'targetType',
            'contactListId',
            'fromDate',
            'thruDate',
            'reason',
            'operationId',
            'wikiPageId',
        ],
    },
    endAccessGrant: {
        service: 'mantle.public.SiteServices.end#AccessGrant',
        fields: ['siteId', 'grantId', 'expectedRevision', 'reason'],
    },
    findAccessGrants: {
        service: 'mantle.public.SiteServices.find#AccessGrants',
        fields: ['siteId', 'contactListId', 'handle', 'limit', 'cursor'],
    },
    storeSubscriptionBinding: {
        service: 'mantle.public.SiteServices.store#SubscriptionBinding',
        fields: [
            'siteId',
            'subscriptionResourceId',
            'targetType',
            'contactListId',
            'reason',
            'wikiPageId',
        ],
    },
    findSubscriptionBindings: {
        service: 'mantle.public.SiteServices.find#SubscriptionBindings',
        fields: ['siteId'],
    },
    getTopicLinks: {
        service: 'mantle.forum.ForumServices.get#TopicLinks',
        fields: ['siteId', 'rootCommEventId'],
    },
    createCaseFromTopic: {
        service: 'mantle.forum.ForumServices.create#CaseFromTopic',
        fields: [
            'siteId',
            'rootCommEventId',
            'postIds',
            'requestCategoryId',
            'reason',
            'operationId',
        ],
    },
    previewCaseReply: {
        service: 'mantle.forum.ForumServices.preview#CaseReply',
        fields: ['siteId', 'rootCommEventId', 'requestId', 'body'],
    },
    publishCaseReply: {
        service: 'mantle.forum.ForumServices.publish#CaseReply',
        fields: [
            'siteId',
            'rootCommEventId',
            'requestId',
            'body',
            'previewHash',
            'operationId',
        ],
    },
    linkDiscussion: {
        service: 'mantle.forum.ForumServices.link#Discussion',
        fields: [
            'siteId',
            'rootCommEventId',
            'sourceType',
            'sourceId',
            'gate',
            'reason',
            'operationId',
        ],
    },
    detachDiscussion: {
        service: 'mantle.forum.ForumServices.detach#Discussion',
        fields: ['siteId', 'linkId', 'confirmAudience', 'reason'],
    },
    draftArticleFromTopic: {
        service: 'mantle.forum.ForumServices.draft#ArticleFromTopic',
        fields: [
            'siteId',
            'rootCommEventId',
            'postIds',
            'title',
            'reviewerUsername',
            'reason',
            'operationId',
        ],
    },
    findModerationScopes: {
        service: 'mantle.forum.ModerationServices.find#ModerationScopes',
        fields: [],
    },
    getRetentionPolicy: {
        service: 'mantle.forum.OperationServices.get#RetentionPolicy',
        fields: ['siteId'],
    },
    storeRetentionPolicy: {
        service: 'mantle.forum.OperationServices.store#RetentionPolicy',
        fields: [
            'siteId',
            'deliveryDays',
            'inboundDays',
            'deletedPostDays',
            'jobDays',
            'invitationDays',
            'expectedRevision',
            'reason',
        ],
    },
    previewOperation: {
        service: 'mantle.forum.OperationServices.preview#Operation',
        fields: ['siteId', 'operation', 'contactListId'],
    },
    startOperation: {
        service: 'mantle.forum.OperationServices.start#Operation',
        fields: [
            'siteId',
            'operation',
            'contactListId',
            'dryRun',
            'expectedRevision',
            'reason',
        ],
    },
    requestPersonalDataAction: {
        service: 'mantle.forum.OperationServices.request#PersonalDataAction',
        fields: ['siteId', 'kind', 'reason', 'confirm'],
    },
    findDataRequests: {
        service: 'mantle.forum.OperationServices.find#DataRequests',
        fields: ['siteId', 'mine', 'limit', 'cursor'],
    },
    decideDataRequest: {
        service: 'mantle.forum.OperationServices.decide#DataRequest',
        fields: [
            'siteId',
            'requestId',
            'decision',
            'reason',
            'expectedRevision',
        ],
    },
    findExports: {
        service: 'mantle.forum.OperationServices.find#Exports',
        fields: ['siteId'],
    },
    getExport: {
        service: 'mantle.forum.OperationServices.get#Export',
        fields: ['siteId', 'exportId'],
    },
    getActivity: {
        service: 'mantle.forum.OperationServices.get#Activity',
        fields: ['siteId', 'contactListId', 'fromDate', 'thruDate', 'interval'],
    },
    exportReport: {
        service: 'mantle.forum.OperationServices.export#Report',
        fields: ['siteId', 'report', 'contactListId', 'fromDate', 'thruDate'],
    },
    registerImport: {
        service: 'mantle.forum.ImportServices.register#Import',
        fields: ['siteId', 'archiveName', 'checksum', 'sourceName'],
    },
    stageImport: {
        service: 'mantle.forum.ImportServices.stage#Import',
        fields: ['siteId', 'importId'],
    },
    storeImportMappings: {
        service: 'mantle.forum.ImportServices.store#ImportMappings',
        fields: ['siteId', 'importId', 'mappings', 'reason'],
    },
    findImports: {
        service: 'mantle.forum.ImportServices.find#Imports',
        fields: ['siteId'],
    },
    getImport: {
        service: 'mantle.forum.ImportServices.get#Import',
        fields: ['siteId', 'importId'],
    },
    runImport: {
        service: 'mantle.forum.ImportServices.run#Import',
        fields: ['siteId', 'importId', 'reason'],
    },
    reconcileImport: {
        service: 'mantle.forum.ImportServices.reconcile#Import',
        fields: ['siteId', 'importId'],
    },
    approveImport: {
        service: 'mantle.forum.ImportServices.approve#Import',
        fields: ['siteId', 'importId', 'role', 'expectedRevision', 'reason'],
    },
    activateImport: {
        service: 'mantle.forum.ImportServices.activate#Import',
        fields: [
            'siteId',
            'importId',
            'sourceFrozen',
            'backupReference',
            'confirm',
        ],
    },
    cancelImport: {
        service: 'mantle.forum.ImportServices.cancel#Import',
        fields: ['siteId', 'importId', 'reason'],
    },
    resolvePermalink: {
        service: 'mantle.forum.ImportServices.resolve#Permalink',
        fields: ['siteId', 'path'],
    },
    issueInvoiceAccess: {
        service: 'mantle.account.PortalServices.issue#InvoiceAccess',
        fields: ['siteId', 'invoiceId'],
    },
    findInvoices: {
        service: 'mantle.account.PortalServices.find#Invoices',
        fields: ['siteId'],
    },
    getInvoice: {
        service: 'mantle.account.PortalServices.get#Invoice',
        fields: ['siteId', 'invoiceId', 'token'],
    },
    startInvoicePayment: {
        service: 'mantle.account.PortalServices.start#InvoicePayment',
        fields: ['siteId', 'invoiceId', 'token', 'operationId', 'confirm'],
    },
    getPaymentResult: {
        service: 'mantle.account.PortalServices.get#PaymentResult',
        // returnToken: the gateway return's key (SEC-PSS-27); returnKey, its old name, from a frontend before it
        fields: ['siteId', 'attemptId', 'token', 'returnToken', 'returnKey'],
    },
    getSubmission: {
        service: 'mantle.account.PortalServices.get#Submission',
        fields: ['siteId', 'orderId', 'token', 'submissionId'],
    },
    submitSupplierBill: {
        service: 'mantle.account.PortalServices.submit#SupplierBill',
        fields: [
            'siteId',
            'orderId',
            'token',
            'referenceNumber',
            'invoiceDate',
            'amount',
            'file',
            'operationId',
        ],
    },
    // Purchasing P16: the Supplier app's home, QuoteResponse and OrderAcknowledgement (mantle.order.SupplierPortalServices)
    getSupplierHome: {
        service: 'mantle.order.SupplierPortalServices.get#SupplierHome',
        fields: ['siteId', 'token'],
    },
    getQuoteInvitation: {
        service: 'mantle.order.SupplierPortalServices.get#QuoteInvitation',
        fields: ['siteId', 'orderId', 'token'],
    },
    saveQuoteResponse: {
        service: 'mantle.order.SupplierPortalServices.save#QuoteResponse',
        fields: [
            'siteId',
            'orderId',
            'token',
            'rfqRevision',
            'otherPartyOrderId',
            'validThruDate',
            'estimatedDeliveryDate',
            'note',
            'lines',
        ],
    },
    submitQuoteResponse: {
        service: 'mantle.order.SupplierPortalServices.submit#QuoteResponse',
        fields: [
            'siteId',
            'orderId',
            'token',
            'rfqRevision',
            'otherPartyOrderId',
            'validThruDate',
            'estimatedDeliveryDate',
            'note',
            'lines',
            'confirm',
            'file',
            'operationId',
        ],
    },
    getPublishedPurchaseOrder: {
        service:
            'mantle.order.SupplierPortalServices.get#PublishedPurchaseOrder',
        fields: ['siteId', 'orderId', 'token'],
    },
    acknowledgePurchaseOrder: {
        service:
            'mantle.order.SupplierPortalServices.acknowledge#PurchaseOrder',
        fields: [
            'siteId',
            'orderId',
            'token',
            'orderRevision',
            'outcome',
            'otherPartyOrderId',
            'note',
            'lines',
            'file',
            'operationId',
        ],
    },
    reportDropShipDelivery: {
        service: 'mantle.order.SupplierPortalServices.report#DropShipDelivery',
        fields: [
            'siteId',
            'orderId',
            'token',
            'trackingCode',
            'shippedDate',
            'note',
            'lines',
            'operationId',
        ],
    },
    // Customer Service P13: the Support app's Feedback page (mantle.request.CaseFeedbackServices)
    getCaseFeedbackInvitation: {
        service: 'mantle.request.CaseFeedbackServices.get#Invitation',
        fields: ['siteId', 'token'],
    },
    submitCaseFeedback: {
        service: 'mantle.request.CaseFeedbackServices.submit#CaseFeedback',
        fields: ['siteId', 'token', 'values', 'operationId'],
    },
    // Customer Service P15: the Support app's help, cases, returns and order cancel (mantle.request.SupportCaseServices,
    // KnowledgeServices, mantle.order.ReturnPolicyServices, OrderChangeServices)
    getSupportHome: {
        service: 'mantle.request.SupportCaseServices.get#SupportHome',
        fields: ['siteId', 'query'],
    },
    findCustomerCases: {
        service: 'mantle.request.SupportCaseServices.find#CustomerCases',
        fields: [
            'siteId',
            'query',
            'statusCategory',
            'customerPartyId',
            'cursor',
            'limit',
        ],
    },
    getCaseIntake: {
        service: 'mantle.request.SupportCaseServices.get#CaseIntake',
        fields: [
            'siteId',
            'token',
            'orderToken',
            'orderId',
            'wikiPageId',
            'query',
        ],
    },
    createCustomerCase: {
        service: 'mantle.request.SupportCaseServices.create#CustomerCase',
        fields: [
            'siteId',
            'token',
            'orderToken',
            'customerPartyId',
            'requestCategoryId',
            'requestTypeEnumId',
            'requestName',
            'description',
            'templateValues',
            'orderId',
            'wikiPageId',
            'firstName',
            'lastName',
            'emailAddress',
            'website',
            'file',
            // SEC-PSS-23: an order link's write needs its emailed code
            'changeCode',
            'operationId',
        ],
    },
    getCustomerCase: {
        service: 'mantle.request.SupportCaseServices.get#CustomerCase',
        fields: ['siteId', 'requestId', 'token'],
    },
    replyCustomerCase: {
        service: 'mantle.request.SupportCaseServices.reply#CustomerCase',
        fields: ['siteId', 'requestId', 'token', 'body', 'file', 'operationId'],
    },
    requestCaseReopen: {
        service: 'mantle.request.SupportCaseServices.request#CaseReopen',
        fields: ['siteId', 'requestId', 'token', 'reason', 'operationId'],
    },
    cancelCustomerCase: {
        service: 'mantle.request.SupportCaseServices.cancel#CustomerCase',
        fields: ['siteId', 'requestId', 'token', 'expectedRevision', 'reason'],
    },
    getCaseFile: {
        service: 'mantle.request.SupportCaseServices.get#CaseFile',
        fields: ['siteId', 'requestId', 'token', 'fileId'],
    },
    getCustomerArticle: {
        service: 'mantle.request.KnowledgeServices.get#CustomerArticle',
        fields: ['siteId', 'wikiPageId'],
    },
    rateArticle: {
        service: 'mantle.request.KnowledgeServices.rate#Article',
        fields: ['siteId', 'wikiPageId', 'token', 'helpful', 'comment'],
    },
    findCustomerReturns: {
        service: 'mantle.order.ReturnPolicyServices.find#CustomerReturns',
        fields: ['siteId', 'query', 'customerPartyId', 'cursor', 'limit'],
    },
    getReturnableOrder: {
        service: 'mantle.order.ReturnPolicyServices.get#ReturnableOrder',
        fields: ['siteId', 'orderToken', 'orderId'],
    },
    requestCustomerReturn: {
        service: 'mantle.order.ReturnPolicyServices.request#CustomerReturn',
        fields: [
            'siteId',
            'orderToken',
            'orderId',
            'lines',
            'customerReference',
            'note',
            'file',
            'changeCode',
            'operationId',
        ],
    },
    getCustomerReturn: {
        service: 'mantle.order.ReturnPolicyServices.get#CustomerReturn',
        fields: ['siteId', 'returnId', 'token'],
    },
    addReturnEvidence: {
        service: 'mantle.order.ReturnPolicyServices.add#ReturnEvidence',
        fields: ['siteId', 'returnId', 'token', 'note', 'file', 'operationId'],
    },
    withdrawCustomerReturn: {
        service: 'mantle.order.ReturnPolicyServices.withdraw#CustomerReturn',
        fields: [
            'siteId',
            'returnId',
            'token',
            'expectedRevision',
            'reason',
            'operationId',
        ],
    },
    getReturnLabel: {
        service: 'mantle.order.ReturnPolicyServices.get#ReturnLabel',
        fields: ['siteId', 'returnId', 'token'],
    },
    requestOrderCancel: {
        service: 'mantle.order.OrderChangeServices.request#CustomerCancel',
        fields: [
            'siteId',
            'orderToken',
            'orderId',
            'lines',
            'reason',
            'consent',
            'changeCode',
            'operationId',
        ],
    },
    // SEC-PSS-23: a guest's order link asks for the code its cancel, return and case need
    sendOrderChangeCode: {
        service: 'mantle.request.SupportCaseServices.send#OrderChangeCode',
        fields: ['siteId', 'orderToken'],
    },
    getOrderCancelRequest: {
        service: 'mantle.order.OrderChangeServices.get#CustomerCancel',
        fields: ['siteId', 'requestId'],
    },
    withdrawOrderCancel: {
        service: 'mantle.order.OrderChangeServices.withdraw#CustomerCancel',
        fields: ['siteId', 'requestId', 'expectedRevision', 'reason'],
    },
    // Shop P1: the Shop app's trusted context
    getShopContext: {
        service: 'mantle.product.ShopCatalogServices.get#ShopContext',
        fields: ['siteId'],
    },
    // Shop P2: the themed page's view, the active release a frontend verifies and renders, the site's generation
    getShopPage: {
        service: 'mantle.public.ThemeServices.get#ShopPage',
        // P3: the catalog kinds' inputs
        fields: [
            'siteId',
            'pageKind',
            'productId',
            'variantId',
            'quantity',
            'productCategoryId',
            'query',
            'sort',
            'cursor',
            'routePath',
        ],
    },
    getShopThemeRelease: {
        service: 'mantle.public.ThemeServices.get#ShopThemeRelease',
        fields: ['siteId', 'releaseId'],
    },
    getShopThemeFiles: {
        service: 'mantle.public.ThemeServices.get#ShopThemeFiles',
        fields: ['siteId', 'releaseId', 'paths'],
    },
    // Shop F55: a binary asset of the active release, by its path and the digest its manifest pins (a download)
    getShopThemeAsset: {
        service: 'mantle.public.ThemeServices.get#ShopThemeAsset',
        fields: ['siteId', 'releaseId', 'path', 'digest'],
    },
    getSiteGeneration: {
        service: 'mantle.public.SiteServices.get#SiteGeneration',
        fields: ['siteId'],
    },
    // Shop P3: the catalog reads (each answers the site's generation and active releaseId)
    getShopHome: {
        service: 'mantle.product.ShopCatalogServices.get#Home',
        fields: ['siteId'],
    },
    getStoreCategories: {
        service: 'mantle.product.ShopCatalogServices.get#Categories',
        fields: ['siteId'],
    },
    getStoreCategory: {
        service: 'mantle.product.ShopCatalogServices.get#Category',
        fields: ['siteId', 'productCategoryId', 'sort', 'cursor', 'limit'],
    },
    findProducts: {
        service: 'mantle.product.ShopCatalogServices.find#Products',
        fields: [
            'siteId',
            'productCategoryId',
            'query',
            'sort',
            'cursor',
            'limit',
        ],
    },
    searchShop: {
        service: 'mantle.product.ShopCatalogServices.search#Shop',
        fields: ['siteId', 'query', 'sort', 'cursor', 'limit'],
    },
    getProduct: {
        service: 'mantle.product.ShopCatalogServices.get#Product',
        fields: ['siteId', 'productId', 'variantId', 'quantity'],
    },
    quoteSelection: {
        service: 'mantle.product.ShopCatalogServices.quote#Selection',
        fields: ['siteId', 'productId', 'variantId', 'quantity'],
    },
    getStorePage: {
        service: 'mantle.product.ShopCatalogServices.get#Page',
        fields: ['siteId', 'routePath'],
    },
    getShopSitemap: {
        service: 'mantle.product.ShopCatalogServices.get#Sitemap',
        fields: ['siteId'],
    },
    // Shop P3 (impl-commerce F75): Commerce P4's live navigation and redirects of a site's Shop mount
    getSiteNavigation: {
        service: 'mantle.public.SiteServices.get#SiteNavigation',
        fields: ['siteId', 'menuKey', 'locale'],
    },
    resolveSiteRedirect: {
        service: 'mantle.public.SiteServices.resolve#SiteRedirect',
        fields: ['siteId', 'path'],
    },
    // Shop P4: the cart (input.token is the presentation session's cart capability; no operation takes an order id)
    getCart: {
        service: 'mantle.order.ShopCartServices.get#Cart',
        fields: ['siteId', 'token'],
    },
    addCartItem: {
        service: 'mantle.order.ShopCartServices.add#CartItem',
        fields: [
            'siteId',
            'token',
            'productId',
            'variantId',
            'quantity',
            'expectedRevision',
            'operationId',
        ],
    },
    updateCartItem: {
        service: 'mantle.order.ShopCartServices.update#CartItem',
        fields: [
            'siteId',
            'token',
            'orderItemSeqId',
            'quantity',
            'expectedRevision',
            'operationId',
        ],
    },
    removeCartItem: {
        service: 'mantle.order.ShopCartServices.remove#CartItem',
        fields: [
            'siteId',
            'token',
            'orderItemSeqId',
            'expectedRevision',
            'operationId',
        ],
    },
    applyPromoCode: {
        service: 'mantle.order.ShopCartServices.apply#PromoCode',
        fields: [
            'siteId',
            'token',
            'promoCode',
            'expectedRevision',
            'operationId',
        ],
    },
    removePromoCode: {
        service: 'mantle.order.ShopCartServices.remove#PromoCode',
        fields: [
            'siteId',
            'token',
            'promoCode',
            'expectedRevision',
            'operationId',
        ],
    },
    attachCart: {
        service: 'mantle.order.ShopCartServices.attach#Cart',
        fields: ['siteId', 'token'],
    },
    releaseCart: {
        service: 'mantle.order.ShopCartServices.release#Cart',
        fields: ['siteId', 'token'],
    },
    // Shop P4 (F61): a product image of a public product, streamed by the frontend
    getShopProductImage: {
        service: 'mantle.product.ShopCatalogServices.get#ProductImage',
        // Shop P8 (F75): v, the generation the image's link was made at (a shared cache keeps only the current one's)
        fields: ['siteId', 'productContentId', 'v'],
    }, // Shop P5: checkout and payment (input.token is the session's cart capability; reference and key are the checkout's
    // return reference and its key, from a provider's return or a refreshed frontend; orderToken is a guest's SalesOrder
    // OrderView capability). No operation takes an order, price, total, customer, store or status.
    beginCheckout: {
        service: 'mantle.order.ShopCheckoutServices.begin#Checkout',
        fields: ['siteId', 'token'],
    },
    getCheckout: {
        service: 'mantle.order.ShopCheckoutServices.get#Checkout',
        fields: ['siteId', 'token', 'reference', 'key'],
    },
    resumeCheckout: {
        service: 'mantle.order.ShopCheckoutServices.resume#Checkout',
        fields: ['siteId', 'token', 'reference', 'key'],
    },
    setCheckoutContact: {
        service: 'mantle.order.ShopCheckoutServices.set#CheckoutContact',
        fields: [
            'siteId',
            'token',
            'emailAddress',
            'name',
            'phone',
            'expectedRevision',
            'operationId',
        ],
    },
    setCheckoutAddresses: {
        service: 'mantle.order.ShopCheckoutServices.set#CheckoutAddresses',
        fields: [
            'siteId',
            'token',
            'expectedRevision',
            'operationId',
            'contactMechId',
            'useSuggestion',
            'toName',
            'address1',
            'address2',
            'city',
            'stateProvinceGeoId',
            'postalCode',
            'countryGeoId',
            'billingSame',
            'billingToName',
            'billingAddress1',
            'billingAddress2',
            'billingCity',
            'billingStateProvinceGeoId',
            'billingPostalCode',
            'billingCountryGeoId',
        ],
    },
    getDeliveryOptions: {
        service: 'mantle.order.ShopCheckoutServices.get#DeliveryOptions',
        fields: ['siteId', 'token'],
    },
    selectDelivery: {
        service: 'mantle.order.ShopCheckoutServices.select#Delivery',
        fields: [
            'siteId',
            'token',
            'carrierPartyId',
            'shipmentMethodEnumId',
            'expectedRevision',
            'operationId',
        ],
    },
    getPaymentOptions: {
        service: 'mantle.order.ShopCheckoutServices.get#PaymentOptions',
        fields: ['siteId', 'token'],
    },
    selectPayment: {
        service: 'mantle.order.ShopCheckoutServices.select#Payment',
        fields: [
            'siteId',
            'token',
            'paymentOptionId',
            'savePaymentMethod',
            'operationId',
        ],
    },
    submitCheckout: {
        service: 'mantle.order.ShopCheckoutServices.submit#Checkout',
        fields: [
            'siteId',
            'token',
            'expectedRevision',
            'termsVersion',
            'acceptTerms',
            'operationId',
            'optIns',
            'recurringConsent',
            // Marketing follow-up 4: the frontend's first-party visitor key; the authority keeps only its digest, where allowed
            'visitorKey',
        ],
    },
    getCheckoutPaymentResult: {
        service: 'mantle.order.ShopCheckoutServices.get#CheckoutPaymentResult',
        fields: ['siteId', 'token', 'reference', 'key', 'returned'],
    },
    getCheckoutPaymentForm: {
        service: 'mantle.order.ShopCheckoutServices.get#CheckoutPaymentForm',
        fields: ['siteId', 'reference', 'key'],
    },
    getOrderConfirmation: {
        service: 'mantle.order.ShopCheckoutServices.get#OrderConfirmation',
        fields: ['siteId', 'token', 'reference', 'key', 'orderToken'],
    },
    // Shop P6: orders, account and digital delivery (mantle.party.ShopCustomerServices, mantle.product.ShopFulfillmentServices);
    // a guest's order link is orderToken, never a party id
    getShopAccount: {
        service: 'mantle.party.ShopCustomerServices.get#Account',
        fields: ['siteId'],
    },
    findShopOrders: {
        service: 'mantle.party.ShopCustomerServices.find#Orders',
        fields: ['siteId', 'orderToken', 'query', 'cursor', 'limit'],
    },
    getShopOrder: {
        service: 'mantle.party.ShopCustomerServices.get#Order',
        fields: ['siteId', 'orderToken', 'orderId'],
    },
    getShopOrderDocument: {
        service: 'mantle.party.ShopCustomerServices.get#OrderDocument',
        fields: ['siteId', 'orderToken', 'orderId', 'invoiceId'],
    },
    previewReorder: {
        service: 'mantle.party.ShopCustomerServices.preview#Reorder',
        fields: ['siteId', 'orderId'],
    },
    reorder: {
        service: 'mantle.party.ShopCustomerServices.reorder#Order',
        fields: [
            'siteId',
            'token',
            'orderId',
            'orderItemSeqIds',
            'operationId',
        ],
    },
    getAddresses: {
        service: 'mantle.party.ShopCustomerServices.get#Addresses',
        fields: ['siteId'],
    },
    storeAddress: {
        service: 'mantle.party.ShopCustomerServices.store#Address',
        fields: [
            'siteId',
            'contactMechId',
            'expectedRevision',
            'purpose',
            'toName',
            'address1',
            'address2',
            'city',
            'stateProvinceGeoId',
            'postalCode',
            'countryGeoId',
            'accessCode',
            'clearAccessCode',
        ],
    },
    endAddress: {
        service: 'mantle.party.ShopCustomerServices.end#Address',
        fields: ['siteId', 'contactMechId'],
    },
    getPaymentMethods: {
        service: 'mantle.party.ShopCustomerServices.get#PaymentMethods',
        fields: ['siteId'],
    },
    beginPaymentMethodSetup: {
        service: 'mantle.party.ShopCustomerServices.begin#PaymentMethodSetup',
        fields: ['siteId'],
    },
    finishPaymentMethodSetup: {
        service: 'mantle.party.ShopCustomerServices.finish#PaymentMethodSetup',
        fields: ['siteId', 'setupReference'],
    },
    endPaymentMethod: {
        service: 'mantle.party.ShopCustomerServices.end#PaymentMethod',
        fields: ['siteId', 'paymentMethodId', 'confirm'],
    },
    getDownloads: {
        service: 'mantle.product.ShopFulfillmentServices.get#Downloads',
        fields: ['siteId', 'orderToken'],
    },
    issueDownload: {
        service: 'mantle.product.ShopFulfillmentServices.issue#Download',
        fields: ['siteId', 'orderToken', 'downloadGrantId'],
    },
    getShopDownload: {
        service: 'mantle.product.ShopFulfillmentServices.get#DownloadFile',
        fields: ['siteId', 'downloadGrantId', 'downloadToken', 'range'],
    },
    // Shop P6 (F6): the PASS Account hub and email preferences (mantle.public.AccountHubServices)
    getAccountHub: {
        service: 'mantle.public.AccountHubServices.get#AccountHub',
        fields: ['siteId'],
    },
    findAccountSessions: {
        service: 'mantle.public.AccountHubServices.find#AccountSessions',
        fields: ['siteId'],
    },
    endAccountSessions: {
        service: 'mantle.public.AccountHubServices.end#AccountSessions',
        fields: ['siteId', 'sessionKey', 'allOthers'],
    },
    getEmailPreferences: {
        service: 'mantle.public.AccountHubServices.get#EmailPreferences',
        fields: ['siteId', 'token', 'confirm'],
    },
    storeEmailPreferences: {
        service: 'mantle.public.AccountHubServices.store#EmailPreferences',
        fields: ['siteId', 'token', 'confirm', 'choices'],
    },
    applyOneClickUnsubscribe: {
        service: 'mantle.public.AccountHubServices.apply#OneClickUnsubscribe',
        fields: ['siteId', 'token'],
    },
    // Commerce P9: a product's reviews (mantle.product.ShopCatalogServices over StoreReviews.js): the approved reviews and the
    // signed-in author's own, a signed-in buyer's review or edit with one photo a call, and a review image by its digest
    getProductReviews: {
        service: 'mantle.product.ShopCatalogServices.get#Reviews',
        fields: ['siteId', 'productId', 'cursor', 'limit'],
    },
    submitProductReview: {
        service: 'mantle.product.ShopCatalogServices.submit#Review',
        fields: [
            'siteId',
            'productId',
            'productReviewId',
            'expectedRevision',
            'rating',
            'body',
            'displayChoice',
            'removeImageSeqIds',
            'file',
        ],
    },
    getShopReviewImage: {
        service: 'mantle.product.ShopCatalogServices.get#ReviewImage',
        fields: ['siteId', 'reviewImage'],
    },
    // Commerce P10: a cart recovery link (token is the link's one-time token, never a cart capability): the signed-in
    // account's cart restored into its session, repriced, its unavailable lines named
    recoverCart: {
        service: 'mantle.order.ShopCartServices.recover#Cart',
        fields: ['siteId', 'token'],
    },
    // Shop P7: prepaid and recurring access (mantle.product.ShopSubscriptionServices), the signed-in verified account's own
    getSubscriptions: {
        service: 'mantle.product.ShopSubscriptionServices.get#Subscriptions',
        fields: ['siteId'],
    },
    getSubscription: {
        service: 'mantle.product.ShopSubscriptionServices.get#Subscription',
        fields: ['siteId', 'contractId'],
    },
    beginSubscriptionPurchase: {
        service:
            'mantle.product.ShopSubscriptionServices.begin#SubscriptionPurchase',
        fields: ['siteId', 'offerId', 'contractId', 'operationId'],
    },
    changeSubscriptionMethod: {
        service:
            'mantle.product.ShopSubscriptionServices.change#SubscriptionMethod',
        fields: [
            'siteId',
            'contractId',
            'paymentMethodId',
            'consent',
            'expectedRevision',
            'operationId',
        ],
    },
    cancelSubscription: {
        service: 'mantle.product.ShopSubscriptionServices.cancel#Subscription',
        fields: [
            'siteId',
            'contractId',
            'reason',
            'expectedRevision',
            'operationId',
        ],
    },
    resumeRenewal: {
        service: 'mantle.product.ShopSubscriptionServices.resume#Renewal',
        fields: ['siteId', 'contractId', 'operationId'],
    },
    // Commerce P14: a store feed's active build served at the Shop mount's feed path (its key and the format's extension)
    getShopFeed: {
        service: 'mantle.product.StoreChannelServices.get#ShopFeed',
        fields: ['siteId', 'feedKey', 'extension'],
    },
    // Dogfood DG6 (plans/Dogfood.md §6.3): mailing lists. An mbox archive imported into a category, the invitations of
    // a list's members, and a held message claimed by its sender
    importMbox: {
        service: 'mantle.forum.ImportServices.import#Mbox',
        fields: [
            'siteId',
            'contactListId',
            'archiveName',
            'checksum',
            'sourceName',
        ],
    },
    getMboxImport: {
        service: 'mantle.forum.ImportServices.get#MboxImport',
        fields: ['siteId', 'importId'],
    },
    inviteListMembers: {
        service: 'mantle.forum.DeliveryServices.invite#ListMembers',
        fields: ['siteId', 'contactListId', 'addresses', 'operationId'],
    },
    claimHeldMail: {
        service: 'mantle.forum.DeliveryServices.claim#HeldMail',
        fields: ['siteId', 'token', 'operationId'],
    },
    // IronStone Sales P13 (impl-sales P13; design-sales §10): PASS Sales' customer quotes (mantle.order.SalesPortalServices)
    findSalesQuotes: {
        service: 'mantle.order.SalesPortalServices.find#CustomerQuotes',
        fields: ['siteId', 'state', 'cursor', 'limit'],
    },
    getSalesQuote: {
        service: 'mantle.order.SalesPortalServices.get#CustomerQuote',
        fields: ['siteId', 'token', 'orderId'],
    },
    getSalesQuoteDocument: {
        service: 'mantle.order.SalesPortalServices.get#QuoteDocument',
        fields: ['siteId', 'token', 'orderId'],
    },
    respondSalesQuote: {
        service: 'mantle.order.SalesPortalServices.respond#CustomerQuote',
        fields: [
            'siteId',
            'token',
            'orderId',
            'action',
            'expectedRevision',
            'acknowledge',
            'purchaseOrder',
            'acceptorName',
            'acceptorTitle',
            'reason',
            'operationId',
        ],
    },
    getSalesQuoteResponse: {
        service: 'mantle.order.SalesPortalServices.get#QuoteResponse',
        fields: ['siteId', 'token', 'orderId'],
    },
    // IronStone Sales P17 (impl-sales P17; design-sales §10): PASS Sales' customer orders, reads only
    findSalesOrders: {
        service: 'mantle.order.SalesPortalServices.find#CustomerOrders',
        fields: ['siteId', 'state', 'reference', 'cursor', 'limit'],
    },
    getSalesOrder: {
        service: 'mantle.order.SalesPortalServices.get#CustomerOrder',
        fields: ['siteId', 'token', 'orderId'],
    },
    getSalesOrderDocument: {
        service: 'mantle.order.SalesPortalServices.get#OrderDocument',
        fields: ['siteId', 'token', 'orderId'],
    },
    // IronStone Marketing P7 (impl-marketing P7; design-marketing §13): PASS Marketing's public subscription
    // (mantle.marketing.MarketingPortalServices)
    getMarketingPublication: {
        service: 'mantle.marketing.MarketingPortalServices.get#Publication',
        fields: ['siteId', 'contactListId'],
    },
    requestSubscription: {
        service: 'mantle.marketing.MarketingPortalServices.request#Subscription',
        fields: [
            'siteId',
            'emailAddress',
            'displayName',
            'contactListIds',
            'consent',
            'operationId',
        ],
    },
    getSubscriptionRequest: {
        service: 'mantle.marketing.MarketingPortalServices.get#SubscriptionRequest',
        fields: ['siteId', 'token'],
    },
    verifySubscription: {
        service: 'mantle.marketing.MarketingPortalServices.verify#Subscription',
        fields: ['siteId', 'token', 'operationId'],
    },
    // IronStone Marketing P12 (impl-marketing P12; design-marketing §13 SubmitForm): the SubmitForm page (a public or an invited
    // publication's form and its answer)
    getMarketingForm: {
        service: 'mantle.marketing.MarketingPortalServices.get#Form',
        fields: ['siteId', 'publicationId', 'token'],
    },
    submitMarketingForm: {
        service: 'mantle.marketing.MarketingPortalServices.submit#Form',
        fields: [
            'siteId',
            'publicationId',
            'token',
            'values',
            'subscribe',
            'subscriptionEmail',
            'operationId',
        ],
    },
    // IronStone Marketing P14 (impl-marketing P14; design-marketing §8 LandingPages, §13.1): a landing page of the marketing mount,
    // read only
    getMarketingPage: {
        service: 'mantle.marketing.MarketingPortalServices.get#Page',
        fields: ['siteId', 'routePath', 'locale'],
    },
    // IronStone Marketing P15 (impl-marketing P15; design-marketing §8 "Capture on the authority", §13.1): the tracking redirect's and
    // pixel's two operations (mr-pass script/TrackingRedirect.js and TrackingPixel.js), never a page's form; the destination comes from
    // the authority alone
    resolveTrackingLink: {
        service: 'mantle.marketing.TrackingServices.resolve#TrackingLink',
        fields: ['siteId', 'code', 'token'],
    },
    recordTrackingEvent: {
        service: 'mantle.marketing.TrackingServices.record#TrackingEvent',
        fields: ['siteId', 'code', 'token', 'visitorKey', 'kind'],
    },
    // IronStone Marketing P16 (impl-marketing P16; design-marketing §13 Event): a published event registration offer, read only
    getMarketingEvent: {
        service: 'mantle.marketing.MarketingPortalServices.get#Event',
        fields: ['siteId', 'eventRegistrationOfferId'],
    },
    // IronStone Marketing P17 (impl-marketing P17; design-marketing §13 Register, Registration): a registration's reservation (an
    // anonymous write PASS's request key and the authority's limits bound), and its completion, payment, read and cancellation by the
    // reservation's capability (input.token), the signed-in buyer's own reservation (reservationId) or the provider's return
    // (reference and key, the state alone)
    reserveRegistration: {
        service: 'mantle.marketing.MarketingPortalServices.reserve#Registration',
        fields: [
            'siteId',
            'eventRegistrationOfferId',
            'lines',
            'buyerName',
            'buyerEmail',
            'operationId',
        ],
    },
    completeRegistration: {
        service: 'mantle.marketing.MarketingPortalServices.complete#Registration',
        fields: [
            'siteId',
            'token',
            'reservationId',
            'attendees',
            'answers',
            'acceptTerms',
            'termsRevision',
            'operationId',
        ],
    },
    startRegistrationPayment: {
        service: 'mantle.marketing.MarketingPortalServices.start#RegistrationPayment',
        fields: [
            'siteId',
            'token',
            'reservationId',
            'priceKey',
            'operationId',
            // Marketing follow-up 5: the frontend's first-party visitor key; the authority keeps only its digest, where allowed
            'visitorKey',
        ],
    },
    // the user's call (Nov 15): the provider's posted form (Accept Hosted) of a pending payment, a fresh token for Register's relay
    getRegistrationPaymentForm: {
        service: 'mantle.marketing.MarketingPortalServices.get#RegistrationPaymentForm',
        fields: ['siteId', 'token', 'reservationId', 'operationId'],
    },
    getRegistration: {
        service: 'mantle.marketing.MarketingPortalServices.get#Registration',
        fields: [
            'siteId',
            'token',
            'reservationId',
            'reference',
            'key',
            'returned',
            'showTicket',
            'confirm',
            'operationId',
        ],
    },
    cancelRegistration: {
        service: 'mantle.marketing.MarketingPortalServices.cancel#Registration',
        fields: [
            'siteId',
            'token',
            'reservationId',
            'registrationIds',
            'reason',
            'confirm',
            // the page told of a full refund, as the event was called off: refused when it takes place again
            'fullRefund',
            'operationId',
        ],
    },
})
