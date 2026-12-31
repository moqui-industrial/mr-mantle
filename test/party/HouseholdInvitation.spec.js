// Invitations to a household (mantle.party.HouseholdInvitationServices, service/mantle/party/HouseholdInvitations.js; mr-home
// plan/design-core-apps.md §4.3). Bob Jones organizes Jones Household with Carol Jones and the child Sam; Erin organizes the Smith
// Household.
// Run: ./moq test mr-mantle --spec HouseholdInvitation
const prefix = "HHI"
const artifact = "mantle.spec.HouseholdInvitation"
const S = "mantle.party.HouseholdInvitationServices."
const password = "Lantern-quartz-41!"
const id = name => prefix + "_" + name
const INVITATION = "mantle.party.HouseholdInvitation"
const Household = () => ec.resource.script("component://mr-mantle/service/mantle/party/Household.js")
const make = (entity, values) => call("create#" + entity, values)
const change = (entity, values) => call("update#" + entity, values)
const rows = (entity, conditions) =>
    Array.from(ec.entity.find(entity).condition(conditions).useCache(false).disableAuthz().list())
const open = list => list.filter(row => row.thruDate == null)
const invitation = householdInvitationId => rows(INVITATION, {householdInvitationId})[0]
const account = username => rows("moqui.security.UserAccount", {username})[0]
const homes = {}
const links = {}

function system(action) {
    login("john.doe")
    const was = ec.artifactExecution.disableAuthz()
    try {
        return action()
    } finally {
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
// A service with authorization on: its answer, or {error}
function answer(service, parameters, granted) {
    if (granted) ec.artifactExecution.push(artifact, "AT_OTHER", "AUTHZA_ALL", true)
    try {
        const out = ec.service.sync().name(service).parameters(parameters).call() || {}
        return ec.message.hasError() ? {error: ec.message.getErrorsString()} : out
    } catch (error) {
        return {error: String(error.message)}
    } finally {
        ec.message.clearErrors()
        if (granted) ec.artifactExecution.pop()
        login("john.doe")
    }
}
// As a user who signed in this many minutes ago
function as(name, service, parameters, minutes = 0) {
    if (name === "john.doe") login(name)
    else ec.user.internalLoginUser(id(name))
    signedInAgo(minutes)
    return answer(service.includes(".") ? service : S + service, parameters, true)
}
// As who has the link, signed in as a user or as nobody: no grant lets them in
function holder(name, service, parameters) {
    if (name) ec.user.internalLoginUser(id(name))
    else logout()
    return answer(S + service, parameters)
}
const withAccount = (token, name, more = {}) =>
    holder(null, "accept#Invitation", {
        token,
        username: id(name),
        newPassword: password,
        newPasswordVerify: password,
        ...more
    })
const summary = (token, name = null) => holder(name, "get#InvitationSummary", {token})
function person(name) {
    make("mantle.party.Party", {partyId: id(name), partyTypeEnumId: "PtyPerson"})
    make("mantle.party.Person", {partyId: id(name), firstName: name, lastName: "Jones"})
    make("moqui.security.UserAccount", {
        userId: id(name),
        username: id(name),
        partyId: id(name),
        emailAddress: id(name).toLowerCase() + "@example.com"
    })
    make("moqui.security.UserGroupMember", {userId: id(name), userGroupId: prefix, fromDate: 0})
}
const joined = (home, name, kind, bundle, managesSignIn = false) =>
    Household().join({
        organizationPartyId: homes[home],
        partyId: id(name),
        memberKindEnumId: "Hmk" + kind,
        householdBundleId: id(bundle),
        managesSignIn
    }).householdMemberId
const QUESTION = "mantle.work.effort.WorkHelpRequest"
// What an action answers in a transaction that is rolled back
function rolledBack(action) {
    login("john.doe")
    const was = ec.artifactExecution.disableAuthz()
    const began = ec.transaction.begin(null)
    try {
        return action()
    } finally {
        ec.transaction.rollback(began, "Household invitation spec", null)
        if (!was) ec.artifactExecution.enableAuthz()
    }
}
// Invites as a user and shows the link: {householdInvitationId, token}
function invited(name, home, values) {
    const made = as(name, "invite#Person", {organizationPartyId: homes[home], ...values})
    if (made.error) throw new Error(made.error)
    const shown = as(name, "reveal#Link", {
        householdInvitationId: made.householdInvitationId,
        baseUrl: "https://home.example.com/"
    })
    if (shown.error) throw new Error(shown.error)
    return {...made, ...shown, token: shown.invitationUrl.split("/h/")[1]}
}
const newPerson = (firstName, kind, bundle) => ({
    firstName,
    lastName: "Jones",
    memberKindEnumId: "Hmk" + kind,
    householdBundleId: id(bundle)
})
const membersOf = (home, partyId) =>
    open(rows("mantle.party.HouseholdMember", {organizationPartyId: homes[home], partyId}))
const held = (home, userId) =>
    open(rows("mantle.party.OrganizationPermission", {organizationPartyId: homes[home], userId}))
const names = list =>
    list
        .map(row => row.userPermissionId.replace("HOUSEHOLD_", ""))
        .sort()
        .join()

// the notices of a household that somebody was given, by topic
const told = (userId, topic) =>
    rows("moqui.security.user.NotificationMessageUser", {userId})
        .map(row => rows("moqui.security.user.NotificationMessage", {notificationMessageId: row.notificationMessageId})[0])
        .filter(row => row.topic === topic)
        .map(row => JSON.parse(row.messageJson))

spec({
    stepwise: true,
    setupSpec() {
        system(() => {
            make("moqui.security.UserGroup", {userGroupId: prefix, description: "Household invitation spec"})
            make("moqui.security.ArtifactGroup", {artifactGroupId: prefix, description: "Household invitation spec"})
            make("moqui.security.ArtifactGroupMember", {
                artifactGroupId: prefix,
                artifactName: artifact,
                artifactTypeEnumId: "AT_OTHER",
                inheritAuthz: "Y"
            })
            for (const userGroupId of [prefix, "ADMIN"]) {
                const artifactAuthzId = prefix + "_" + userGroupId
                make("moqui.security.ArtifactAuthz", {
                    artifactAuthzId,
                    userGroupId,
                    artifactGroupId: prefix,
                    authzTypeEnumId: "AUTHZT_ALLOW",
                    authzActionEnumId: "AUTHZA_ALL"
                })
                make("moqui.security.ArtifactAuthzFilter", {artifactAuthzId, entityFilterSetId: "MANTLE_USER_ORG"})
            }
            make("moqui.security.UserPermission", {userPermissionId: id("MONEY"), description: "Household spec money"})
            const bundle = (name, kind, permissions, appKeys, isExtra) => {
                const householdBundleId = id(name)
                make("mantle.party.HouseholdBundle", {
                    householdBundleId,
                    memberKindEnumId: "Hmk" + kind,
                    description: name,
                    isExtra
                })
                for (const userPermissionId of permissions)
                    make("mantle.party.HouseholdBundlePermission", {householdBundleId, userPermissionId})
                for (const appKey of appKeys) make("mantle.party.HouseholdBundleApp", {householdBundleId, appKey})
            }
            bundle(
                "ORGANIZER",
                "Member",
                ["HOUSEHOLD_VIEW", "HOUSEHOLD_MEMBER_MANAGE", "HOUSEHOLD_ACCESS_MANAGE", "HOUSEHOLD_GUEST_INVITE"],
                ["today", "lab"]
            )
            bundle("MEMBER", "Member", ["HOUSEHOLD_VIEW", "HOUSEHOLD_GUEST_INVITE"], ["today"])
            bundle("CHILD", "Child", ["HOUSEHOLD_VIEW"], ["today", "chores"])
            bundle("GUEST", "Guest", [], ["today"])
            bundle("MANAGER", "Member", [id("MONEY")], [], "Y")
            for (const name of ["BOB", "CAROL", "SAM", "ERIN", "FRAN", "GRANT"]) person(name)
            for (const home of ["JONES", "SMITH"])
                homes[home] = call("mantle.party.HouseholdServices.create#Household", {
                    householdName: home + " Household"
                }).organizationPartyId
            joined("JONES", "BOB", "Member", "ORGANIZER")
            joined("JONES", "CAROL", "Member", "MEMBER")
            joined("JONES", "SAM", "Child", "CHILD", true)
            joined("SMITH", "ERIN", "Member", "ORGANIZER")
        })
    }
})

feature("who adds people invites them, after saying who they are, and gives what they may give", {
    when() {
        const jones = {organizationPartyId: homes.JONES}
        const invite = (name, values, minutes) => as(name, "invite#Person", {...jones, ...values}, minutes).error || ""
        return {
            late: invite("BOB", newPerson("Dan", "Member", "MEMBER"), 60),
            guest: as("CAROL", "invite#Person", {...jones, ...newPerson("Gil", "Guest", "GUEST")}),
            member: invite("CAROL", newPerson("Dan", "Member", "MEMBER")),
            child: invite("SAM", newPerson("Gus", "Guest", "GUEST")),
            outside: invite("ERIN", newPerson("Dan", "Member", "MEMBER")),
            signsIn: invite("BOB", {householdMemberId: membersOf("JONES", id("CAROL"))[0].householdMemberId}),
            lists: ["BOB", "CAROL"].map(name =>
                Array.from(as(name, "find#Invitations", jones).invitationList).map(row => row.name + " " + row.works)
            ),
            others: as("ERIN", "find#Invitations", jones).error
        }
    },
    then({late, guest, member, child, outside, signsIn, lists, others}) {
        late != "" && !late.includes("PERMISSION_DENIED")
        guest.linkPending == true && guest.mailSent == false
        member.includes("PERMISSION_DENIED") && child.includes("PERMISSION_DENIED")
        outside.includes("RECORD_UNAVAILABLE") && others.includes("RECORD_UNAVAILABLE")
        signsIn.includes("HAS_ACCOUNT")
        lists.map(list => list.join()).join(" / ") == "Gil Jones true / Gil Jones true"
    }
})

feature("a permission that bundles start with later on keeps no organizer from inviting, and a member gives what they hold", {
    when() {
        const {token} = invited("BOB", "JONES", newPerson("Max", "Member", "MEMBER"))
        return rolledBack(() => {
            const jones = {organizationPartyId: homes.JONES}
            const later = id("LATER")
            make("moqui.security.UserPermission", {userPermissionId: later, description: "Household spec later"})
            for (const bundle of ["ORGANIZER", "MEMBER"])
                make("mantle.party.HouseholdBundlePermission", {householdBundleId: id(bundle), userPermissionId: later})
            // Carol may add people, and organizes nothing
            make("mantle.party.OrganizationPermission", {
                ...jones,
                userId: id("CAROL"),
                partyId: id("CAROL"),
                userPermissionId: "HOUSEHOLD_MEMBER_MANAGE",
                fromDate: 0
            })
            const invite = bundle => as("BOB", "invite#Person", {...jones, ...newPerson("New", "Member", bundle)}).error || ""
            const mayPlace = (name, ...userPermissionIds) => {
                ec.user.internalLoginUser(id(name))
                const answer = Household().mayPlace(homes.JONES, "HmkMember", userPermissionIds)
                login("john.doe")
                return answer
            }
            return {
                step: summary(token).step,
                byBob: ["MEMBER", "ORGANIZER"].map(invite).join(),
                byCarol: [mayPlace("CAROL", "HOUSEHOLD_VIEW"), mayPlace("CAROL", "HOUSEHOLD_VIEW", later)].join(),
                holds: names(held("JONES", id("BOB"))).includes("LATER")
            }
        })
    },
    then({step, byBob, byCarol, holds}) {
        step == "invitation"
        byBob == ","
        byCarol == "true,false"
        holds == false
    }
})

feature("a new person reads what they are given, makes one account and is in the household by it", {
    when() {
        links.dan = invited("BOB", "JONES", {...newPerson("Dan", "Member", "MEMBER"), message: "Come in"})
        const {householdInvitationId, token, qrSvg, expireDate} = links.dan
        const before = {...invitation(householdInvitationId)}
        const told = summary(token)
        const people = () => rows("mantle.party.Person", {firstName: "Dan", lastName: "Jones"}).length
        const weak = withAccount(token, "DAN", {newPassword: "short", newPasswordVerify: "short"})
        const afterWeak = [people(), summary(token).step].join()
        // an address that another account has
        const accepted = withAccount(token, "DAN", {emailAddress: "hhi_erin@example.com"})
        const made = account(id("DAN"))
        return {
            before,
            days: (Number(expireDate) - Date.now()) / 86400000,
            qrSvg,
            told,
            weak,
            afterWeak,
            accepted,
            made,
            member: membersOf("JONES", made?.partyId)[0],
            grants: held("JONES", made?.userId),
            row: invitation(householdInvitationId),
            again: holder(null, "accept#Invitation", {token: "0123456789", username: id("DAN2")}),
            used: withAccount(token, "DAN2"),
        }
    },
    then({before, days, qrSvg, told, weak, afterWeak, accepted, made, member, grants, row, again, used}) {
        before.tokenHash == ec.user.singleUseCodeHash(links.dan.token) && before.linkShownDate != null
        days > 6.9 && days < 7.1
        qrSvg.includes("<svg")
        told.step == "invitation" && told.inviterName == "BOB Jones" && told.householdName == "JONES Household"
        told.invitedName == "Dan Jones" && told.personalMessage == "Come in" && told.isOrganizer == false
        Array.from(told.appKeys).join() == "today" && told.emailAddress == null && told.signedInMode == null
        weak.error != null && afterWeak == "0,invitation"
        accepted.applied == true && accepted.step == "done"
        made.emailAddress == null
        member.managesSignIn == "N" && member.memberKindEnumId == "HmkMember"
        names(grants) == "GUEST_INVITE,VIEW" && grants.every(grant => grant.grantedByUserId == id("BOB"))
        row.statusId == "HinvAccepted" && row.partyId == made.partyId
        // the same is said of a link that was used and one that never was
        used.reasonCode == "INVITATION_SPENT" && used.reason == again.reason && account(id("DAN2")) == null
    }
})

feature("a child who was there without a sign-in gets one by the invitation, which the household keeps", {
    when() {
        const place = system(() =>
            Household().join({
                organizationPartyId: homes.JONES,
                partyId: (() => {
                    make("mantle.party.Party", {
                        partyId: id("TIM"),
                        partyTypeEnumId: "PtyPerson",
                        ownerPartyId: homes.JONES
                    })
                    make("mantle.party.Person", {partyId: id("TIM"), firstName: "Tim"})
                    return id("TIM")
                })(),
                memberKindEnumId: "HmkChild",
                householdBundleId: id("CHILD")
            })
        )
        const link = invited("BOB", "JONES", {householdMemberId: place.householdMemberId})
        const twice = as("BOB", "invite#Person", {
            organizationPartyId: homes.JONES,
            householdMemberId: place.householdMemberId
        }).error
        const accepted = withAccount(link.token, "TIM")
        return {
            days: (Number(link.expireDate) - Date.now()) / 86400000,
            twice,
            accepted,
            partyId: account(id("TIM"))?.partyId,
            places: membersOf("JONES", id("TIM")),
            placeId: place.householdMemberId,
            grants: names(held("JONES", account(id("TIM"))?.userId))
        }
    },
    then({days, twice, accepted, partyId, places, placeId, grants}) {
        days > 0.9 && days < 1.1
        twice.includes("ALREADY_INVITED")
        accepted.step == "done" && partyId == id("TIM")
        places.length == 1 && places[0].householdMemberId == placeId && places[0].managesSignIn == "Y"
        grants == "VIEW"
    }
})

feature("somebody with an account of their own takes the place made for them, with what was shared with it and asked of it", {
    when() {
        const place = as("BOB", "mantle.party.HouseholdServices.add#Member", {
            organizationPartyId: homes.JONES,
            ...newPerson("Fran", "Member", "MEMBER")
        })
        system(() => {
            make("mantle.party.HouseholdMemberApp", {
                householdMemberId: place.householdMemberId,
                appKey: "lab",
                fromDate: Date.now(),
                isAdjustment: "Y"
            })
            make("mantle.party.RecordAudienceParty", {
                recordEntityName: "mantle.work.effort.WorkEffort",
                recordId: prefix,
                organizationPartyId: homes.JONES,
                partyId: place.partyId,
                fromDate: Date.now()
            })
            // the one that stands to Fran is from before: asked while Fran left, by somebody who still saw Fran there
            for (const [name, askedPartyId] of [["BEFORE", id("FRAN")], ["PLACE", place.partyId]])
                make(QUESTION, {
                    workHelpRequestId: id(name),
                    organizationPartyId: homes.JONES,
                    recordEntityName: "mantle.work.effort.WorkEffort",
                    recordId: id(name),
                    helpKindEnumId: "WhkReview",
                    askedByPartyId: id("BOB"),
                    askedPartyId
                })
        })
        const link = invited("BOB", "JONES", {householdMemberId: place.householdMemberId})
        const mode = summary(link.token, "FRAN").signedInMode
        const accepted = holder("FRAN", "accept#Invitation", {token: link.token})
        const again = holder("FRAN", "accept#Invitation", {token: link.token})
        const mine = membersOf("JONES", id("FRAN"))[0]
        return {
            mode,
            accepted,
            again,
            left: membersOf("JONES", place.partyId).length,
            disabled: rows("mantle.party.Party", {partyId: place.partyId})[0].disabled,
            apps: open(rows("mantle.party.HouseholdMemberApp", {householdMemberId: mine?.householdMemberId}))
                .map(row => row.appKey)
                .sort()
                .join(),
            chosen: rows("mantle.party.RecordAudienceParty", {recordId: prefix}).map(row => row.partyId).join(),
            questions: ["BEFORE", "PLACE"]
                .map(name => rows(QUESTION, {workHelpRequestId: id(name)})[0])
                .map(row => row.askedPartyId + (row.thruDate ? " over" : ""))
                .join(),
            managesSignIn: mine?.managesSignIn,
            member: holder("FRAN", "accept#Invitation", {token: invited("BOB", "JONES", newPerson("Hal", "Guest", "GUEST")).token})
        }
    },
    then({mode, accepted, again, left, disabled, apps, chosen, questions, managesSignIn, member}) {
        mode == "accept" && accepted.step == "done" && accepted.retried == false
        again.applied == true && again.retried == true
        left == 0 && disabled == "Y"
        apps == "lab,today" && chosen == id("FRAN") && managesSignIn == "N"
        questions == id("FRAN") + " over," + id("FRAN")
        member.reasonCode == "ALREADY_MEMBER"
    }
})

feature("a child whose sign-in another household keeps is in the new one once an organizer there agrees", {
    when() {
        const invite = () => invited("ERIN", "SMITH", newPerson("Sammy", "Child", "CHILD"))
        const confirm = (name, home, householdInvitationId, agree, more = {}, minutes = 0) =>
            as(name, "confirm#Invitation", {organizationPartyId: homes[home], householdInvitationId, agree, ...more}, minutes).error || ""
        const trusted = () =>
            rows("mantle.party.PartyRelationship", {relationshipTypeEnumId: "PrtTrustedHousehold", fromPartyId: homes.JONES})
        const waiting = name =>
            Array.from(as(name, "find#Invitations", {organizationPartyId: homes.JONES}).confirmationList || [])
        const declined = invite()
        holder("SAM", "accept#Invitation", {token: declined.token})
        const no = confirm("BOB", "JONES", declined.householdInvitationId, false)
        const afterNo = summary(declined.token, "SAM").step
        const link = invite()
        const mode = summary(link.token, "SAM")
        const accepted = holder("SAM", "accept#Invitation", {token: link.token})
        const {householdInvitationId} = link
        return {
            no,
            afterNo,
            mode,
            accepted,
            before: membersOf("SMITH", id("SAM")).length,
            seen: Array.from(as("ERIN", "find#Invitations", {organizationPartyId: homes.SMITH}).invitationList)
                .map(row => row.name + " " + row.state)
                .join(),
            asked: waiting("BOB"),
            told: ["BOB", "CAROL"].map(name =>
                told(id(name), "HouseholdInvitation").filter(message => message.organizationPartyId === homes.JONES)
            ),
            notAsked: waiting("CAROL").length,
            refused: [
                confirm("CAROL", "JONES", householdInvitationId, true),
                confirm("ERIN", "SMITH", householdInvitationId, true)
            ],
            // who invited may add nobody there any more
            late: (() => {
                const {organizationPermissionId} = held("SMITH", id("ERIN")).find(
                    row => row.userPermissionId === "HOUSEHOLD_MEMBER_MANAGE"
                )
                const until = thruDate =>
                    system(() => change("mantle.party.OrganizationPermission", {organizationPermissionId, thruDate}))
                until(Date.now() - 1000)
                const error = confirm("BOB", "JONES", householdInvitationId, true)
                until(null)
                return [error, membersOf("SMITH", id("SAM")).length].join()
            })(),
            // to trust that household in the same step asks who they are, before the child is in it
            asks: [!!confirm("BOB", "JONES", householdInvitationId, true, {trusts: true}, 60), membersOf("SMITH", id("SAM")).length, trusted().length],
            agreed: confirm("BOB", "JONES", householdInvitationId, true, {trusts: true}),
            trusts: trusted().map(row => row.toPartyId),
            after: membersOf("SMITH", id("SAM")),
            keeps: membersOf("JONES", id("SAM"))[0].managesSignIn,
            row: invitation(householdInvitationId)
        }
    },
    then({no, afterNo, mode, accepted, before, seen, asked, told, notAsked, refused, late, asks, agreed, trusts, after, keeps, row}) {
        no == "" && afterNo == "spent"
        mode.signedInMode == "keeper" && mode.confirmingName == "JONES Household"
        accepted.step == "confirming" && before == 0
        seen == "Sammy Jones confirming"
        asked.length == 1 && asked[0].name == "SAM Jones" && asked[0].householdName == "SMITH Household"
        asked[0].isTrusted == false
        asks == [true, 0, 0]
        trusts == [homes.SMITH]
        notAsked == 0
        // once for each invitation, to who organizes that household alone
        told[0].map(message => message.memberName + " " + message.otherName).join() == "SAM Jones SMITH Household,SAM Jones SMITH Household"
        told[1].length == 0
        refused[0].includes("PERMISSION_DENIED") && refused[1].includes("RECORD_UNAVAILABLE")
        late.includes("INVITATION_OVER") && late.endsWith(",0")
        agreed == ""
        after.length == 1 && after[0].managesSignIn == "N" && keeps == "Y"
        row.statusId == "HinvAccepted" && row.confirmedByUserId == id("BOB")
    }
})

feature("what an invitation gives is asked of who invited again, as it is accepted", {
    when() {
        const {token} = invited("BOB", "JONES", newPerson("Olga", "Member", "ORGANIZER"))
        const member = membersOf("JONES", id("BOB"))[0]
        const access = held("JONES", id("BOB")).find(row => row.userPermissionId === "HOUSEHOLD_ACCESS_MANAGE")
        const after = (entity, values, create) =>
            rolledBack(() => {
                if (create) make(entity, values)
                else change(entity, values)
                return [summary(token).step, withAccount(token, "OLGA").reasonCode].join()
            })
        const thruDate = Date.now() - 1000
        return {
            before: summary(token).isOrganizer,
            changes: [
                after("mantle.party.HouseholdMember", {householdMemberId: member.householdMemberId, thruDate}),
                after("mantle.party.OrganizationPermission", {
                    organizationPermissionId: access.organizationPermissionId,
                    thruDate
                }),
                after("mantle.party.HouseholdProfile", {organizationPartyId: homes.JONES, closedDate: thruDate}),
                after("moqui.security.UserAccount", {userId: id("BOB"), disabled: "Y"}),
                after(
                    "mantle.party.HouseholdBundlePermission",
                    {householdBundleId: id("ORGANIZER"), userPermissionId: "HOUSEHOLD_LINK_SHARE"},
                    true
                )
            ],
            // a lock after failed sign-ins ends by itself, and takes nothing from who they invited
            locked: rolledBack(() => {
                change("moqui.security.UserAccount", {userId: id("BOB"), disabled: "Y", disabledDateTime: Date.now()})
                return [summary(token).step, withAccount(token, "OLGA").step].join()
            }),
            still: summary(token).step
        }
    },
    then({before, changes, locked, still}) {
        before == true && still == "invitation" && locked == "invitation,done"
        // an organizer gives what their own bundle starts with now, before they hold it too
        changes.join(" ") == [...Array(4).fill("spent,INVITATION_SPENT"), "invitation,"].join(" ")
    }
})

feature("an invitation is for the place as it was: when that changes it is over, and they are invited again", {
    when() {
        const jones = {organizationPartyId: homes.JONES}
        const emailAddress = "hhi_uma@example.com"
        const uma = as("BOB", "mantle.party.HouseholdServices.add#Member", {...jones, ...newPerson("Uma", "Guest", "GUEST")})
        const invite = (name, values) => as(name, "invite#Person", {...jones, ...values})
        const listed = more =>
            Array.from(as("BOB", "find#Invitations", {...jones, ...more}).invitationList)
                .filter(row => row.name === "Uma Jones")
                .map(row => row.state)
                .join()
        const first = invited("CAROL", "JONES", {householdMemberId: uma.householdMemberId, emailAddress})
        const before = [summary(first.token).step, listed()].join()
        const {householdMemberId} = as("BOB", "mantle.party.HouseholdServices.change#MemberKind", {
            ...jones,
            householdMemberId: uma.householdMemberId,
            memberKindEnumId: "HmkChild",
            householdBundleId: id("CHILD")
        })
        const {householdInvitationId} = first
        const over = {
            steps: [summary(first.token).step, withAccount(first.token, "UMA").reasonCode].join(),
            sent: ["reveal#Link", "resend#Invitation"].map(name => as("CAROL", name, {householdInvitationId}).error || ""),
            lists: [listed(), listed({includeEnded: true})]
        }
        const second = invited("BOB", "JONES", {householdMemberId, emailAddress})
        const told = summary(second.token)
        const others = invite("CAROL", {...newPerson("Uma", "Guest", "GUEST"), emailAddress}).error || ""
        as("BOB", "mantle.party.HouseholdServices.end#Member", {...jones, householdMemberId, endReason: "Moved"})
        const third = invited("BOB", "JONES", {...newPerson("Uma", "Guest", "GUEST"), emailAddress})
        return {
            before,
            over,
            firstEnded: invitation(householdInvitationId).statusId,
            days: (Number(second.expireDate) - Date.now()) / 86400000,
            told: told.memberKindEnumId,
            others,
            secondEnded: invitation(second.householdInvitationId).statusId,
            third: summary(third.token).step
        }
    },
    then({before, over, firstEnded, days, told, others, secondEnded, third}) {
        before == "invitation,waiting"
        over.steps == "spent,INVITATION_SPENT"
        over.sent.every(error => error.includes("INVITATION_OVER"))
        over.lists.join("/") == "/ended"
        firstEnded == "HinvRevoked" && days < 1.1 && told == "HmkChild"
        others.includes("Somebody else in the household")
        secondEnded == "HinvRevoked" && third == "invitation"
    }
})

feature("of two accepts, or an accept and its end, at once one counts", {
    when() {
        const race = (firstName, other) => {
            const link = invited("BOB", "JONES", newPerson(firstName, "Guest", "GUEST"))
            const out = parallel(
                2,
                (thread, {token, householdInvitationId, other, username, password}) => {
                    const S = "mantle.party.HouseholdInvitationServices."
                    if (thread === 1 && other === "end") {
                        ec.user.internalLoginUser("HHI_BOB")
                        const out = ec.service
                            .sync()
                            .name(S + "revoke#Invitation")
                            .parameters({householdInvitationId})
                            .disableAuthz()
                        try {
                            out.call()
                            const refused = ec.message.hasError()
                            ec.message.clearErrors()
                            return refused ? "refused" : "ended"
                        } catch (error) {
                            ec.message.clearErrors()
                            return "refused"
                        }
                    }
                    const parameters = {
                        token,
                        username: username + thread,
                        newPassword: password,
                        newPasswordVerify: password
                    }
                    const out = ec.service.sync().name(S + "accept#Invitation").parameters(parameters).call()
                    return out.applied ? out.step : out.reasonCode
                },
                {...link, qrSvg: null, other, username: id(firstName.toUpperCase()), password},
                {transaction: false}
            )
            const accounts = [0, 1].filter(thread => account(id(firstName.toUpperCase()) + thread)).length
            return Array.from(out).sort().join() + " " + accounts
        }
        return {both: race("Ina", "accept"), ended: race("Jon", "end")}
    },
    then({both, ended}) {
        both == "INVITATION_SPENT,done 1"
        ["done,refused 1", "INVITATION_SPENT,ended 0"].includes(ended)
    }
})

feature("who runs the server invites the first organizer of a household, and nobody after that", {
    when() {
        const organizationPartyId = system(
            () =>
                call("mantle.party.HouseholdServices.create#Household", {householdName: "New Household"}).organizationPartyId
        )
        homes.NEW = organizationPartyId
        const plain = as("john.doe", "invite#Person", {organizationPartyId, ...newPerson("Kim", "Member", "MEMBER")}).error
        const link = invited("john.doe", "NEW", newPerson("Grant", "Member", "ORGANIZER"))
        const second = invited("john.doe", "NEW", newPerson("Lee", "Member", "ORGANIZER"))
        return {
            plain,
            accepted: holder("GRANT", "accept#Invitation", {token: link.token}).step,
            organizers: Array.from(Household().organizers(organizationPartyId)).join(),
            // their coming in makes what the household shares, and is told to who invited them
            made: !!rows("mantle.party.HouseholdProfile", {organizationPartyId})[0].setUpDate,
            joined: told(ec.user.userId, "HouseholdJoined").filter(message => message.organizationPartyId === organizationPartyId).length,
            second: summary(second.token).step,
            after: as("john.doe", "find#Invitations", {organizationPartyId}).error || "",
            // the one that is over is another's to send again
            resent: as("GRANT", "resend#Invitation", {householdInvitationId: second.householdInvitationId}).linkPending
        }
    },
    then({plain, accepted, organizers, made, joined, second, after, resent}) {
        plain.includes("BUNDLE_UNAVAILABLE")
        made == true && joined == 1
        accepted == "done" && organizers == id("GRANT")
        second == "spent" && after.includes("RECORD_UNAVAILABLE")
        resent == true
    }
})

feature("the link is mailed once it commits, and an earlier one works no more", {
    when() {
        const capture = ec.factory.getTool("MailCapture")
        const emailTemplateId = "MANTLE_HOME_INVITATION"
        const template = rows("moqui.basic.email.EmailTemplate", {emailTemplateId})[0]
        const from = {emailTemplateId, emailServerId: template.emailServerId, fromAddress: template.fromAddress || ""}
        system(() => {
            make("moqui.basic.email.EmailServer", {emailServerId: prefix, smtpHost: "127.0.0.1", smtpPort: "9", smtpStartTls: "N"})
            change("moqui.basic.email.EmailTemplate", {
                emailTemplateId,
                emailServerId: prefix,
                fromAddress: "home@example.com"
            })
        })
        capture.enable()
        capture.clear()
        const mailed = () => {
            assert(ec.factory.waitWorkerPoolEmpty(50), "The mail did not go out")
            return (/https:\/\/home\.example\.com\/h\/([A-Za-z0-9_-]+)/.exec(String(capture.last()?.body || "")) || [])[1]
        }
        const baseUrl = "https://home.example.com"
        try {
            const sent = as("BOB", "invite#Person", {
                organizationPartyId: homes.JONES,
                ...newPerson("Mia", "Member", "MEMBER"),
                emailAddress: "hhi_mia@example.com",
                baseUrl
            })
        const first = mailed()
            const {householdInvitationId} = sent
            const told = summary(first).emailAddress
            as("BOB", "resend#Invitation", {householdInvitationId, baseUrl})
            const second = mailed()
            const steps = [first, second].map(token => summary(token).step).join()
            const accepted = withAccount(second, "MIA", {emailAddress: "hhi_other@example.com"}).step
            const deliveries = rows("mantle.party.MessageDelivery", {recordId: householdInvitationId})
            return {sent, first, second, told, steps, accepted, deliveries, address: account(id("MIA"))?.emailAddress}
        } finally {
            system(() => change("moqui.basic.email.EmailTemplate", from))
        }
    },
    then({sent, first, second, told, steps, accepted, deliveries, address}) {
        sent.mailSent == true && sent.linkPending == false
        first != null && second != null && first != second
        told == "hhi_mia@example.com" && steps == "spent,invitation"
        accepted == "done" && address == "hhi_mia@example.com"
        deliveries.length == 2 && deliveries.every(row => row.statusId == "MdsSent" && row.organizationPartyId == homes.JONES)
        !JSON.stringify(deliveries).includes(second)
    }
})

feature("the invitations of an account end with what else it gave, and those to its address", {
    when() {
        const invite = (firstName, emailAddress) =>
            as("ERIN", "invite#Person", {
                organizationPartyId: homes.SMITH,
                ...newPerson(firstName, "Guest", "GUEST"),
                emailAddress
            }).householdInvitationId
        const ids = [invite("Ned", null), invite("Fran", "HHI_Fran@example.com"), invite("Ola", "hhi_ola@example.com")]
        const state = () => ids.map(found => invitation(found).statusId.replace("Hinv", "")).join()
        const end = userId => system(() => call("org.moqui.impl.UserServices.end#IssuedAccess", {userId}))
        end(id("FRAN"))
        const afterFran = state()
        end(id("ERIN"))
        return {afterFran, afterErin: state(), failed: Array.from(end(id("ERIN")).failedKinds).join()}
    },
    then({afterFran, afterErin, failed}) {
        afterFran == "Waiting,Revoked,Waiting"
        afterErin == "Revoked,Revoked,Revoked"
        failed == ""
    }
})
