// Smithy's deploy environments and deployments (mr-pass plan/design-smithy.md "Deploy environments (DG10)", §11
// Pipelines; SmithyPipelines.js findCiEnvironments, storeCiEnvironment, findDeployments, getDeployment, requestDeploy,
// decideDeploy, cancelDeploy, deploymentNotice) over the framework's engine (org.moqui.git.GitCiServices,
// docs/interfaces/Pipelines.md "Deployments"), called as the caller: an environment is a Maintainer's, its target's
// token an item of an operational vault the Maintainer is a member of (vaultId; Smithy takes no token, and hasToken says
// the vault holds it); a Developer asks for a deployment, a Reporter is refused; a Maintainer
// decides, never the one who asked, and a deployment with a lease is approved in the framework's lease dialog by an
// approver of the vault (another Maintainer is told who); where an operator set an approver group, on the environment or on
// its managed instances, its members decide and are offered it, whatever their role, and a Maintainer outside it neither
// decides nor takes the approval away; the operator of a site, an Owner on its pages, decides where no group is set; who has no
// confirmed address or is suspended on the site decides nothing and is named as no approver; a Developer cancels their own, a Maintainer any; a hidden repository's deployments
// are Not Found; with no approver group, a deployment waiting for approval is told to the Maintainers and Owners who
// decide it. The
// engine runs the environment's pipeline on a fake host, where nothing runs: the run's success is played by moving the
// deployment to waiting-approval as the engine does when its run passes, so the states are checked up to the decision,
// and the deploy step (which finds no component.xml here) is not. Regression suite: these are rules.
// Run: ./moq test mr-mantle --spec SmithyDeployments
const lib = ec.resource.script("component://mr-mantle/test/smithy/SmithySpecLib.js")
const SITE = "SDP_SITE"
const HOST = "sdp.smithy.test"
const CI = "org.moqui.git.GitCiServices."
const TOKEN = "sdp-target-token-0123456789abcdefghij"
const VAULT = "SDP_VAULT"
const OTHER_VAULT = "SDP_OTHER_VAULT"
const ids = {}
/* An operation in a transaction of its own, as each request is: the engine moves a deployment by a conditional
   statement, which a transaction held across operations (the feature's) would not read back. */
function op(username, operation, input = {}) {
    let out
    try {
        ec.transaction.runRequireNew(null, "Smithy deployment spec operation", () => {
            out = lib.op(username, SITE, operation, {repositoryId: ids.repositoryId, ...input})
        })
    } catch (error) {
        // a refusal marks its transaction rollback-only: the answer is the refusal
        ec.message.clearErrors()
        if (out === undefined) throw error
    }
    return out
}
const CI_XML =
    '<ci><pipeline name="deploy" on="deploy">' +
    '<job name="check" image="moqui-build"><step run="true"/></job></pipeline></ci>\n'
const deploymentRow = deploymentId => lib.row("moqui.resource.GitDeployment", {deploymentId})
/* The engine queues a deployment's run once the request commits, and moves it to waiting-pipeline then: waits for that. */
function settled(deploymentId) {
    const state = () =>
        ec.entity
            .find("moqui.resource.GitDeployment")
            .condition("deploymentId", deploymentId)
            .useCache(false)
            .disableAuthz()
            .one()?.statusId
    for (const started = Date.now(); state() === "GdpRequested" && Date.now() - started < 5000;);
    return state()
}
/* As the engine moves a deployment whose run passed, for an environment that requires approval. */
function passed(deploymentId) {
    settled(deploymentId)
    lib.set("moqui.resource.GitDeployment", {deploymentId}, {statusId: "GdpWaitingApproval"})
}
/* Rows that operations read, each operation in a transaction of its own. */
const committed = work => ec.transaction.runRequireNew(null, "Smithy deployment spec rows", work)
/* A user group and its members, as an operator keeps them in the server's own tools. */
function group(userGroupId, userIds) {
    committed(() => {
        if (!lib.row("moqui.security.UserGroup", {userGroupId})) lib.make("moqui.security.UserGroup", {userGroupId, description: userGroupId})
        for (const userId of userIds)
            lib.make("moqui.security.UserGroupMember", {userGroupId, userId, fromDate: ec.user.nowTimestamp - 60000})
    })
}
/* The engine's notice to a deployment's requester that it waits for approval (deploy.rs notify). */
const toldRequester = (userId, deploymentId) =>
    ec.makeNotificationMessage()
        .topic("GitDeployment")
        .subTopic(ids.repositoryId)
        .userId(userId)
        .message({deploymentId, repositoryId: ids.repositoryId, statusId: "GdpWaitingApproval", statusCode: "waiting-approval"})
        .persistOnSend(true)
        .send()
const notices = userId =>
    Array.from(ec.entity.find("moqui.security.user.NotificationMessageUser").condition({userId}).disableAuthz().list())
        .map(row => lib.row("moqui.security.user.NotificationMessage", {notificationMessageId: row.notificationMessageId}))
        .filter(message => message && message.topic === "GitDeployment" && message.subTopic === ids.repositoryId)

spec({
    requires: ["git"],
    setupSpec() {
        login(lib.OPERATOR)
        lib.site(SITE)
        Object.assign(ids, lib.tracker(SITE, "SDP", "sdpgroup"))
        lib.account(SITE, "SDP_DEV", {handle: "sdpdev"})
        lib.settled(SITE, "SDP_DEV")
        lib.role(SITE, {repositoryId: ids.repositoryId}, "SDP_DEV", "SmrDeveloper")
        lib.set("mantle.smithy.SmithyRepository", {repositoryId: ids.repositoryId}, {pipelinesEnabled: "Y"})
        lib.make("mantle.public.PublicSiteHost", {hostname: HOST, siteId: SITE, canonical: "Y"})
        ids.ownerId = "smithy:group:" + ids.groupId
        // the engine on, with a fake container host where nothing runs
        if (!lib.row("moqui.server.instance.InstanceHostType", {hostTypeId: "fake"}))
            lib.make("moqui.server.instance.InstanceHostType", {
                hostTypeId: "fake",
                runStartService: "org.moqui.dev.InstanceServices.start#RunFake",
                runInspectService: "org.moqui.dev.InstanceServices.inspect#RunFake",
                runRemoveService: "org.moqui.dev.InstanceServices.remove#RunFake",
                runCleanupService: "org.moqui.dev.InstanceServices.cleanup#RunsFake"
            })
        lib.make("moqui.server.instance.InstanceHost", {instanceHostId: "SDP_FAKE", hostTypeId: "fake", hostAddress: "hang"})
        lib.run(CI + "store#RunnerPool", {
            runnerPoolId: "SDP_TRUSTED",
            poolName: "default",
            ownerId: ids.ownerId,
            instanceHostId: "SDP_FAKE",
            trusted: true,
            enabled: true,
            maxConcurrent: 2,
            allowedImages: "moqui-build*"
        })
        ids.head = lib.commit(ids.repositoryId, "Start", {"README.md": "# Code\n", "ci.xml": CI_XML})
        lib.settle(ids.repositoryId)
        // the operational vault of the target's token, SDP_MAINT a member of it, and another vault nobody here is in (a
        // vault's own rules are the framework's: its rows only, as a member's client would leave them)
        for (const vaultId of [VAULT, OTHER_VAULT])
            if (!lib.row("moqui.security.vault.Vault", {vaultId}))
                lib.make("moqui.security.vault.Vault", {
                    vaultId,
                    vaultKindEnumId: "VkOperational",
                    lockEnumId: "VlSharedKey",
                    ownerUserId: vaultId === VAULT ? "SDP_MAINT" : "SDP_OWNER",
                    keyVersion: 1,
                    revision: 1,
                    vaultName: vaultId
                })
        if (!lib.row("moqui.security.vault.VaultMember", {vaultId: VAULT, userId: "SDP_MAINT", keyVersion: 1}))
            lib.make("moqui.security.vault.VaultMember", {
                vaultId: VAULT,
                userId: "SDP_MAINT",
                keyVersion: 1,
                roleEnumId: "VrManage",
                fromDate: ec.user.nowTimestamp
            })
    },
    cleanupSpec() {
        if (lib.row("moqui.security.vault.VaultItem", {vaultItemId: "SDP_TOKEN_ITEM"}))
            lib.run("delete#moqui.security.vault.VaultItem", {vaultItemId: "SDP_TOKEN_ITEM"})
        // the engine off again for the specs after this one, and nothing of this spec's left running
        if (lib.row("moqui.resource.GitRunnerPool", {runnerPoolId: "SDP_TRUSTED"}))
            lib.run(CI + "store#RunnerPool", {runnerPoolId: "SDP_TRUSTED", enabled: false})
        if (!ids.repositoryId) return
        for (const run of Array.from(
            ec.entity.find("moqui.resource.GitPipelineRun").condition("repositoryId", ids.repositoryId).disableAuthz().list()
        ))
            if (["GciWaiting", "GciQueued", "GciRunning"].includes(run.statusId)) {
                ec.service
                    .sync()
                    .name(CI + "cancel#PipelineRun")
                    .parameters({pipelineRunId: run.pipelineRunId, includeHidden: true})
                    .disableAuthz()
                    .call()
                ec.message.clearErrors()
            }
    }
})

feature("an environment is a Maintainer's: its token is an item of a vault the Maintainer is in, never a parameter, in no list or receipt", {
    when() {
        const input = {
            name: "demo",
            targetUrl: "https://deploy.sdp.example.com",
            vaultId: VAULT,
            requiredPipeline: "deploy",
            dataTypes: "seed, seed-initial",
            approvalRequired: "Y",
            allowedRefs: "main",
            operationId: "sdp-env-1"
        }
        const developer = op("SDP_DEV", "storeCiEnvironment", {...input, operationId: "sdp-env-dev"})
        const stored = op("SDP_MAINT", "storeCiEnvironment", input)
        ids.environmentId = stored.environmentId
        // the token, made in the vault by a member's client: the item bound to the environment
        if (lib.row("moqui.security.vault.VaultItem", {vaultItemId: "SDP_TOKEN_ITEM"}))
            lib.run("delete#moqui.security.vault.VaultItem", {vaultItemId: "SDP_TOKEN_ITEM"})
        lib.make("moqui.security.vault.VaultItem", {
            vaultItemId: "SDP_TOKEN_ITEM",
            vaultId: VAULT,
            keyVersion: 1,
            revision: 1,
            vaultItemTypeId: "api-key",
            bindingKey: "GitCiEnvironment:" + stored.environmentId + ":targetToken",
            itemName: "demo target token",
            bodyCipher: "sealed",
            createdDate: ec.user.nowTimestamp
        })
        const withUser = op("SDP_MAINT", "storeCiEnvironment", {
            environmentId: stored.environmentId,
            cloneUrl: "https://someone:secret@git.example.com/a.git"
        })
        const targetWithUser = op("SDP_MAINT", "storeCiEnvironment", {
            environmentId: stored.environmentId,
            targetUrl: "https://deployer:secret@deploy.sdp.example.com"
        })
        // Smithy names no approver group (a framework group, another site's, would be told of the repository and decide)
        const withGroup = lib.service("SDP_MAINT", "mantle.smithy.SmithyPipelineServices.store#Environment", {
            input: {siteId: SITE, repositoryId: ids.repositoryId, environmentId: stored.environmentId, approverGroupId: "ADMIN"}
        })
        // one an operator set in the server's own tools stays through a save, and is named to no one here
        const environmentRow = {gitCiEnvironmentId: stored.environmentId}
        lib.set("moqui.resource.GitCiEnvironment", environmentRow, {approverUserGroupId: "ADMIN"})
        op("SDP_MAINT", "storeCiEnvironment", {environmentId: stored.environmentId, dataTypes: input.dataTypes})
        const operatorsGroup = {
            kept: lib.row("moqui.resource.GitCiEnvironment", environmentRow).approverUserGroupId,
            told: JSON.stringify(op("SDP_MAINT", "findCiEnvironments")).includes("ADMIN")
        }
        // and a save is taken when that group is no longer there
        lib.set("moqui.resource.GitCiEnvironment", environmentRow, {approverUserGroupId: "SDP_GONE_GROUP"})
        const saved = op("SDP_MAINT", "storeCiEnvironment", {environmentId: stored.environmentId, dataTypes: input.dataTypes})
        operatorsGroup.savedWithoutIt = saved.environmentId === stored.environmentId
        lib.set("moqui.resource.GitCiEnvironment", environmentRow, {approverUserGroupId: null})
        const receipt = lib.row("moqui.service.OperationReceipt", {
            receiptKind: "forum",
            callerKey: "sdp-env-1",
            operationType: "smithy.storeCiEnvironment"
        })
        const listed = op("SDP_DEV", "findCiEnvironments")
        // a token is never a parameter; a vault the Maintainer is not a member of, or none of that id, is refused alike;
        // and an environment without approval: only unprotected branches wait
        const withToken = op("SDP_MAINT", "storeCiEnvironment", {environmentId: stored.environmentId, token: TOKEN})
        const otherVault = op("SDP_MAINT", "storeCiEnvironment", {environmentId: stored.environmentId, vaultId: OTHER_VAULT})
        const noVault = op("SDP_MAINT", "storeCiEnvironment", {environmentId: stored.environmentId, vaultId: "SDP_NO_VAULT"})
        const manyTypes = op("SDP_MAINT", "storeCiEnvironment", {
            environmentId: stored.environmentId,
            dataTypes: Array.from({length: 21}, (_, k) => "type" + k).join(",")
        })
        const badType = op("SDP_MAINT", "storeCiEnvironment", {environmentId: stored.environmentId, dataTypes: "seed;demo"})
        const unapproved = op("SDP_MAINT", "storeCiEnvironment", {name: "preview", allowedRefs: "main", operationId: "sdp-env-2"})
        const byMaintainer = op("SDP_MAINT", "findCiEnvironments").environmentList
        op("SDP_MAINT", "deleteCiEnvironment", {environmentId: unapproved.environmentId})
        return {
            withToken,
            otherVault,
            noVault,
            manyTypes,
            badType,
            byMaintainer,
            developer,
            stored,
            withUser,
            targetWithUser,
            groupRefused: withGroup.refused === true && withGroup.message.includes("approverGroupId"),
            operatorsGroup,
            receiptText: receipt ? JSON.stringify(receipt.getMap()) : "",
            receiptFound: !!receipt,
            listed,
            listedText: JSON.stringify(listed),
            reporter: op("SDP_REPORTER", "findCiEnvironments")
        }
    },
    then({
        developer,
        stored,
        withUser,
        targetWithUser,
        groupRefused,
        operatorsGroup,
        receiptText,
        receiptFound,
        listed,
        listedText,
        reporter,
        withToken,
        otherVault,
        noVault,
        manyTypes,
        badType,
        byMaintainer
    }) {
        // no operation takes a token
        withToken.kind == "Unprocessable"
        withToken.message == "Unsupported request field: token"
        // Smithy's own refusals, by their field, before the engine's
        otherVault.kind == "Unprocessable"
        otherVault.message.startsWith("vaultId:")
        noVault.message == otherVault.message
        manyTypes.message.startsWith("dataTypes must be")
        badType.message.startsWith("dataTypes must be")
        // the target's address is the engine's to give: a Maintainer's, not a Developer's
        listed.environmentList[0].targetUrl == null
        listed.environmentList[0].vaultId == null
        byMaintainer.find(env => env.name == "demo").targetUrl == "https://deploy.sdp.example.com"
        byMaintainer.find(env => env.name == "demo").vaultId == VAULT
        listed.environmentList[0].dataTypes == ["seed", "seed-initial"]
        listed.environmentList[0].approvalFor == "every"
        byMaintainer.find(env => env.name == "preview").approvalFor == "unprotected"
        developer.reason == "accessDenied"
        typeof stored.environmentId == "string"
        withUser.kind == "Unprocessable"
        targetWithUser.kind == "Unprocessable"
        targetWithUser.message.includes("targetUrl")
        groupRefused == true
        operatorsGroup == {kept: "ADMIN", told: false, savedWithoutIt: true}
        !("approverGroupId" in listed.environmentList[0])
        receiptFound == true
        !receiptText.includes(TOKEN)
        listed.environmentList.length == 1
        listed.environmentList[0].name == "demo"
        listed.environmentList[0].hasToken == true
        listed.environmentList[0].requiredPipeline == "deploy"
        listed.environmentList[0].approvalRequired == true
        listed.canChange == false
        listed.canDeploy == true
        !listedText.includes(TOKEN)
        reporter.reason == "accessDenied"
    }
})

feature("a Developer asks for a deployment and a Reporter is refused; a Maintainer decides it, never the one who asked", {
    when() {
        const ask = (username, operationId) => op(username, "requestDeploy", {environment: "demo", operationId})
        const reporter = ask("SDP_REPORTER", "sdp-deploy-rep")
        const asked = ask("SDP_DEV", "sdp-deploy-1")
        ids.deploymentId = asked.deploymentId
        const queued = settled(asked.deploymentId)
        const waiting = deploymentRow(asked.deploymentId)
        // its run passed (played): it waits for an approver
        passed(asked.deploymentId)
        const byDeveloper = op("SDP_DEV", "decideDeploy", {deploymentId: asked.deploymentId, decision: "approve"})
        const developerView = op("SDP_DEV", "getDeployment", {deploymentId: asked.deploymentId})
        const maintainerView = op("SDP_MAINT", "getDeployment", {deploymentId: asked.deploymentId})
        // a Maintainer's own request: decided by another Maintainer only
        const own = ask("SDP_MAINT", "sdp-deploy-2")
        ids.ownDeploymentId = own.deploymentId
        passed(own.deploymentId)
        const ownDecision = op("SDP_MAINT", "decideDeploy", {deploymentId: own.deploymentId, decision: "approve"})
        const ownView = op("SDP_MAINT", "getDeployment", {deploymentId: own.deploymentId})
        const refused = op("SDP_MAINT", "decideDeploy", {
            deploymentId: asked.deploymentId,
            decision: "refuse",
            reason: "Not today"
        })
        const again = op("SDP_MAINT", "decideDeploy", {deploymentId: asked.deploymentId, decision: "approve"})
        const listed = op("SDP_DEV", "findDeployments", {environment: "demo"})
        const reporterReads = {
            list: op("SDP_REPORTER", "findDeployments"),
            one: op("SDP_REPORTER", "getDeployment", {deploymentId: asked.deploymentId})
        }
        return {
            reporterReads,
            reporter,
            asked,
            queued,
            waiting,
            byDeveloper,
            developerView,
            maintainerView,
            own,
            ownDecision,
            ownView,
            refused,
            again,
            listed,
            row: deploymentRow(asked.deploymentId)
        }
    },
    then(out) {
        out.reporter.reason == "accessDenied"
        typeof out.asked.deploymentId == "string"
        out.asked.state == "waiting-pipeline"
        out.queued == "GdpWaitingPipeline"
        typeof out.asked.runNum == "number"
        out.waiting.requestedByUserId == "SDP_DEV"
        out.waiting.commitId == ids.head
        out.byDeveloper.reason == "accessDenied"
        out.developerView.deployment.state == "waiting-approval"
        out.developerView.deployment.approvalRequired == true
        out.developerView.deployment.requestedBy == "sdpdev"
        out.developerView.capabilities.canDecide == false
        out.maintainerView.capabilities.canDecide == true
        out.ownDecision.reason == "accessDenied"
        out.ownView.capabilities.canDecide == false
        out.refused.state == "refused"
        out.again.kind == "Conflict"
        out.row.statusId == "GdpRefused"
        out.row.decidedByUserId == "SDP_MAINT"
        // the reason is Smithy's audit's, not the engine's error or the commit's status
        !String(out.row.errorText || "").includes("Not today")
        out.reporterReads.list.reason == "accessDenied"
        out.reporterReads.one.reason == "accessDenied"
        out.listed.deploymentList.length == 2
        out.listed.deploymentList.some(
            d => d.deploymentId == ids.deploymentId && d.state == "refused" && d.refusedBy == "sdpmaint"
        )
    }
})

feature("a Developer cancels their own deployment, a Maintainer any; another Developer's is not theirs to cancel", {
    when() {
        const runsToday = () => {
            const counts = JSON.parse(
                lib.row("mantle.forum.ForumMemberState", {siteId: SITE, partyId: "SDP_DEV"})?.dailyCounts || "{}"
            )
            return Object.entries(counts)
                .filter(([name]) => /pipeline/i.test(name))
                .reduce((sum, [, count]) => sum + Number(count || 0), 0)
        }
        const before = runsToday()
        const mine = op("SDP_DEV", "requestDeploy", {environment: "demo", operationId: "sdp-deploy-3"})
        settled(mine.deploymentId)
        const counted = runsToday() - before
        // a retry answers the first call's deployment and makes none
        const deployments = () =>
            ec.entity.find("moqui.resource.GitDeployment").condition("repositoryId", ids.repositoryId).disableAuthz().count()
        const made = deployments()
        const retried = op("SDP_DEV", "requestDeploy", {environment: "demo", operationId: "sdp-deploy-3"})
        const madeAfter = deployments()
        const notTheirs = op("SDP_DEV", "cancelDeploy", {deploymentId: ids.ownDeploymentId})
        const own = op("SDP_DEV", "cancelDeploy", {deploymentId: mine.deploymentId})
        const anyByMaintainer = op("SDP_OWNER", "cancelDeploy", {deploymentId: ids.ownDeploymentId})
        const ended = op("SDP_OWNER", "cancelDeploy", {deploymentId: ids.ownDeploymentId})
        // deploying, its step not begun (as the engine leaves one until its step claims it): cancelled, as the page says
        const ready = op("SDP_DEV", "requestDeploy", {environment: "demo", operationId: "sdp-deploy-5"}).deploymentId
        settled(ready)
        lib.set("moqui.resource.GitDeployment", {deploymentId: ready}, {statusId: "GdpDeploying"})
        const readyView = op("SDP_OWNER", "getDeployment", {deploymentId: ready}).capabilities
        // in an archived repository nothing is cancelled, as the page offers no Cancel there
        lib.set("moqui.resource.GitRepository", {repositoryId: ids.repositoryId}, {archivedDate: ec.user.nowTimestamp})
        const archivedView = op("SDP_OWNER", "getDeployment", {deploymentId: ready}).capabilities
        const archivedCancel = op("SDP_OWNER", "cancelDeploy", {deploymentId: ready})
        lib.set("moqui.resource.GitRepository", {repositoryId: ids.repositoryId}, {archivedDate: null})
        const readyCancel = op("SDP_OWNER", "cancelDeploy", {deploymentId: ready})
        // the target's answer: its problems (its own words) are a Maintainer's to read
        lib.set(
            "moqui.resource.GitDeployment",
            {deploymentId: mine.deploymentId},
            {
                deployResult: JSON.stringify({status: "deployed", component: "code", problems: ["/srv/moqui/secret path"]})
            }
        )
        const resultFor = username => op(username, "getDeployment", {deploymentId: mine.deploymentId}).deployment.result
        return {
            notTheirs,
            own,
            anyByMaintainer,
            ended,
            run: deploymentRow(mine.deploymentId),
            counted,
            retried,
            mine,
            made,
            madeAfter,
            readyView,
            readyCancel,
            archivedView,
            archivedCancel,
            developerResult: resultFor("SDP_DEV"),
            maintainerResult: resultFor("SDP_MAINT")
        }
    },
    then(out) {
        const {notTheirs, own, anyByMaintainer, ended, run, counted, retried, mine, made, madeAfter, readyView, readyCancel} = out
        out.archivedView.canCancel == false
        out.archivedCancel.kind == "Conflict"
        out.archivedCancel.reason == "repositoryArchived"
        out.developerResult.status == "deployed"
        !("problems" in out.developerResult)
        out.maintainerResult.problems == ["/srv/moqui/secret path"]
        // a deploy run counts in the day's runs as a manual one
        counted == 1
        retried.deploymentId == mine.deploymentId
        madeAfter == made
        readyView.canCancel == true
        readyCancel.state == "cancelled"
        notTheirs.reason == "accessDenied"
        own.state == "cancelled"
        anyByMaintainer.state == "cancelled"
        ended.kind == "Conflict"
        run.statusId == "GdpCancelled"
    }
})

feature(
    "a deployment waiting for approval with no approver group is told to the Maintainers and Owners; a hidden repository's are Not Found",
    {
        when() {
            // a deployment whose run passed (played), and the engine's notice to its requester (deploy.rs notify)
            const waiting = op("SDP_DEV", "requestDeploy", {environment: "demo", operationId: "sdp-deploy-4"}).deploymentId
            passed(waiting)
            const before = {
                maintainer: notices("SDP_MAINT").length,
                owner: notices("SDP_OWNER").length,
                dev: notices("SDP_DEV").length
            }
            ec.makeNotificationMessage()
                .topic("GitDeployment")
                .subTopic(ids.repositoryId)
                .userId("SDP_DEV")
                .title("The deployment waits for approval")
                .message({
                    deploymentId: waiting,
                    repositoryId: ids.repositoryId,
                    environment: "demo",
                    commitId: ids.head,
                    statusId: "GdpWaitingApproval"
                })
                .persistOnSend(true)
                .send()
            // a notice that says waiting-approval of one that no longer waits (refused) tells nobody more
            ec.makeNotificationMessage()
                .topic("GitDeployment")
                .subTopic(ids.repositoryId)
                .userId("SDP_DEV")
                .message({deploymentId: ids.deploymentId, repositoryId: ids.repositoryId, statusId: "GdpWaitingApproval", statusCode: "waiting-approval"})
                .persistOnSend(true)
                .send()
            // Smithy's notice names its values in a fixed title template (SEC-SCR-05): the title still reads in full
            const ownerTitle = notices("SDP_OWNER").slice(-1)[0]?.titleText || ""
            const told = {
                ownerTitle,
                maintainer: notices("SDP_MAINT").length - before.maintainer,
                owner: notices("SDP_OWNER").length - before.owner,
                requester: notices("SDP_DEV").length - before.dev,
                reporter: notices("SDP_REPORTER").length
            }
            op("SDP_OWNER", "cancelDeploy", {deploymentId: waiting})
            // a Maintainer's own request: the other Maintainers and Owners are told, not the requester again
            const owned = op("SDP_MAINT", "requestDeploy", {environment: "demo", operationId: "sdp-deploy-6"}).deploymentId
            passed(owned)
            const beforeOwned = {maintainer: notices("SDP_MAINT").length, owner: notices("SDP_OWNER").length}
            ec.makeNotificationMessage()
                .topic("GitDeployment")
                .subTopic(ids.repositoryId)
                .userId("SDP_MAINT")
                .message({deploymentId: owned, repositoryId: ids.repositoryId, statusId: "GdpWaitingApproval", statusCode: "waiting-approval"})
                .persistOnSend(true)
                .send()
            const toldOwned = {
                requester: notices("SDP_MAINT").length - beforeOwned.maintainer,
                owner: notices("SDP_OWNER").length - beforeOwned.owner
            }
            op("SDP_OWNER", "cancelDeploy", {deploymentId: owned})
            lib.set("mantle.smithy.SmithyRepository", {repositoryId: ids.repositoryId}, {hiddenDate: ec.user.nowTimestamp})
            const hidden = {
                list: op("SDP_DEV", "findDeployments"),
                one: op("SDP_DEV", "getDeployment", {deploymentId: ids.deploymentId}),
                ask: op("SDP_DEV", "requestDeploy", {environment: "demo", operationId: "sdp-deploy-hidden"})
            }
            lib.set("mantle.smithy.SmithyRepository", {repositoryId: ids.repositoryId}, {hiddenDate: null})
            return {told, toldOwned, hidden}
        },
        then({told, toldOwned, hidden}) {
            toldOwned.requester == 1
            toldOwned.owner == 1
            told.ownerTitle.startsWith("The deployment of ")
            told.ownerTitle.includes(" to demo waits for approval")
            !told.ownerTitle.includes("${")
            told.maintainer == 1
            told.owner == 1
            // the requester has the engine's own notices only
            told.requester == 2
            told.reporter == 0
            hidden.list.kind == "NotFound"
            hidden.one.kind == "NotFound"
            hidden.ask.kind == "NotFound"
        }
    }
)

feature("a deployment with a lease is approved in the lease dialog by an approver of the vault; another Maintainer is told who", {
    when() {
        // a deployment whose run passed (played), with the lease of its target's token as the engine asks for it; the
        // vault's approvers: SDP_OWNER, and SDP_DEV, who asked for it and so does not approve it (SDP_MAINT manages the vault)
        const deploymentId = op("SDP_DEV", "requestDeploy", {environment: "demo", operationId: "sdp-deploy-lease"}).deploymentId
        passed(deploymentId)
        const lease = {
            vaultId: VAULT,
            keyVersion: 1,
            statusId: "VlsRequested",
            approvedByUserId: null,
            requestedDate: ec.user.nowTimestamp
        }
        if (lib.row("moqui.security.vault.VaultLease", {leaseId: "SDP_LEASE"}))
            lib.set("moqui.security.vault.VaultLease", {leaseId: "SDP_LEASE"}, lease)
        else lib.make("moqui.security.vault.VaultLease", {leaseId: "SDP_LEASE", ...lease})
        lib.set("moqui.resource.GitDeployment", {deploymentId}, {leaseId: "SDP_LEASE"})
        for (const userId of ["SDP_OWNER", "SDP_DEV"])
            if (!lib.row("moqui.security.vault.VaultMember", {vaultId: VAULT, userId, keyVersion: 1}))
                lib.make("moqui.security.vault.VaultMember", {
                    vaultId: VAULT,
                    userId,
                    keyVersion: 1,
                    roleEnumId: "VrApprove",
                    fromDate: ec.user.nowTimestamp
                })
        const read = username => op(username, "getDeployment", {deploymentId}).lease
        const approve = username => op(username, "decideDeploy", {deploymentId, decision: "approve"})
        const waiting = {developer: read("SDP_DEV"), owner: read("SDP_OWNER")}
        const notApprover = approve("SDP_MAINT")
        const approver = approve("SDP_OWNER")
        const row = deploymentRow(deploymentId)
        // approved in the dialog (as approve#VaultLease leaves it): the page says so
        lib.set("moqui.security.vault.VaultLease", {leaseId: "SDP_LEASE"}, {statusId: "VlsOpen", approvedByUserId: "SDP_OWNER"})
        const open = read("SDP_DEV")
        // opened by who asked for it, which the engine refuses the deployment for: Smithy does not approve it
        lib.set("moqui.security.vault.VaultLease", {leaseId: "SDP_LEASE"}, {approvedByUserId: "SDP_DEV"})
        const byRequester = approve("SDP_OWNER")
        lib.set("moqui.security.vault.VaultLease", {leaseId: "SDP_LEASE"}, {statusId: "VlsEnded"})
        const ended = approve("SDP_OWNER")
        op("SDP_OWNER", "cancelDeploy", {deploymentId})
        return {waiting, notApprover, approver, row, open, byRequester, ended}
    },
    then({waiting, notApprover, approver, row, open, byRequester, ended}) {
        waiting.developer.leaseId == "SDP_LEASE"
        waiting.developer.state == "waiting"
        // who approves it is a Maintainer's to read
        waiting.developer.approvers == null
        waiting.developer.canApprove == false
        waiting.owner.approvers.join() == "sdpowner"
        waiting.owner.canApprove == true
        notApprover.kind == "Conflict"
        notApprover.reason == "vaultApproverRequired"
        notApprover.message.includes("@sdpowner")
        !notApprover.message.includes("@sdpdev")
        approver.state == "waiting-approval"
        approver.leaseId == "SDP_LEASE"
        // nothing is decided until the lease is opened
        row.statusId == "GdpWaitingApproval"
        row.decidedByUserId == null
        open.state == "open"
        open.approvedBy == "sdpowner"
        byRequester.kind == "Conflict"
        byRequester.message.includes("does not decide this deployment")
        ended.kind == "Conflict"
        ended.message.includes("has ended")
    }
})

feature("where an operator set an approver group its members decide a deployment and are offered it; a Maintainer outside it does neither", {
    when() {
        // the members: an account with no role here, and the Developer who asks
        group("SDP_APPROVERS", ["SDP_STRANGER", "SDP_DEV"])
        // and two from whom Smithy takes no write: one with no address (a member of a user group is an internal account,
        // whose address counts as confirmed), and one suspended on the site
        const held = ["SDP_UNCONFIRMED", "SDP_SUSPENDED"]
        committed(() => {
            lib.account(SITE, "SDP_UNCONFIRMED", {handle: "sdpunconfirmed", unconfirmed: true})
            lib.set("moqui.security.UserAccount", {userId: "SDP_UNCONFIRMED"}, {emailAddress: null})
            lib.account(SITE, "SDP_SUSPENDED", {handle: "sdpsuspended"})
            lib.sanction(SITE, "SDP_SUSPENDED", "suspend")
        })
        group("SDP_APPROVERS", held)
        const setGroup = approverUserGroupId =>
            lib.set("moqui.resource.GitCiEnvironment", {gitCiEnvironmentId: ids.environmentId}, {approverUserGroupId})
        const ask = operationId => {
            const {deploymentId} = op("SDP_DEV", "requestDeploy", {environment: "demo", operationId})
            passed(deploymentId)
            return deploymentId
        }
        const view = (username, deploymentId) => op(username, "getDeployment", {deploymentId})
        const decide = (username, deploymentId, decision) => op(username, "decideDeploy", {deploymentId, decision})
        const refusedId = ask("sdp-deploy-group-1")
        const noRole = {one: view("SDP_STRANGER", refusedId), list: op("SDP_STRANGER", "findDeployments")}
        setGroup("SDP_APPROVERS")
        const out = {
            noRole,
            maintainer: view("SDP_MAINT", refusedId),
            requester: view("SDP_DEV", refusedId),
            member: view("SDP_STRANGER", refusedId),
            memberList: op("SDP_STRANGER", "findDeployments"),
            notMember: view("SDP_AUTHOR", refusedId),
            byMaintainer: ["approve", "refuse"].map(decision => decide("SDP_MAINT", refusedId, decision)),
            byRequester: decide("SDP_DEV", refusedId, "approve"),
            byHeld: held.map(username => decide(username, refusedId, "refuse")),
            // the engine's answer, by which a deployment that waits is told and a lease's approval is taken
            deciders: Array.from(
                lib.run(CI + "find#GitDeploymentDeciders", {
                    deploymentId: refusedId, userIds: ["SDP_MAINT", "SDP_DEV", "SDP_STRANGER", ...held]
                }).userIds
            ),
            waits: deploymentRow(refusedId).statusId,
            byMember: decide("SDP_STRANGER", refusedId, "refuse"),
            row: deploymentRow(refusedId)
        }
        // with a lease: the vault's approvers are SDP_OWNER, SDP_DEV and now the member and the two
        const leasedId = ask("sdp-deploy-group-2")
        committed(() => {
            for (const userId of ["SDP_STRANGER", ...held])
                lib.make("moqui.security.vault.VaultMember", {
                    vaultId: VAULT, userId, keyVersion: 1, roleEnumId: "VrApprove", fromDate: ec.user.nowTimestamp
                })
        })
        const setLease = fields => lib.set("moqui.security.vault.VaultLease", {leaseId: "SDP_LEASE"}, fields)
        setLease({statusId: "VlsRequested", approvedByUserId: null})
        lib.set("moqui.resource.GitDeployment", {deploymentId: leasedId}, {leaseId: "SDP_LEASE"})
        out.lease = {
            member: view("SDP_STRANGER", leasedId).lease,
            owner: view("SDP_OWNER", leasedId).lease,
            byOwner: decide("SDP_OWNER", leasedId, "approve"),
            byMember: decide("SDP_STRANGER", leasedId, "approve")
        }
        setLease({statusId: "VlsOpen", approvedByUserId: "SDP_OWNER"})
        out.lease.openedByOwner = decide("SDP_STRANGER", leasedId, "approve")
        setLease({approvedByUserId: "SDP_STRANGER"})
        out.lease.openedByMember = decide("SDP_STRANGER", leasedId, "approve")
        // the environment itself: its approval is not a Maintainer's outside the group to take away, the rest is
        const store = fields => op("SDP_MAINT", "storeCiEnvironment", {environmentId: ids.environmentId, ...fields})
        const demo = username => op(username, "findCiEnvironments").environmentList.find(env => env.name === "demo")
        out.environment = {
            seen: demo("SDP_MAINT"),
            approvalOff: store({approvalRequired: "N"}),
            deleted: op("SDP_MAINT", "deleteCiEnvironment", {environmentId: ids.environmentId}),
            other: store({dataTypes: "seed", approvalRequired: "Y"})
        }
        group("SDP_APPROVERS", ["SDP_MAINT"])
        out.environment.byMember = store({approvalRequired: "N"})
        out.environment.after = demo("SDP_MAINT")
        store({approvalRequired: "Y"})
        // the group of its managed instances: the Maintainers and Owners who are in it decide, and are told
        setGroup(null)
        group("SDP_INSTANCE_APPROVERS", ["SDP_OWNER"])
        committed(() =>
            lib.make("moqui.server.instance.InstanceEnvironment", {
                environmentId: "SDP_INSTANCES", approverUserGroupId: "SDP_INSTANCE_APPROVERS"
            })
        )
        const managedId = ask("sdp-deploy-group-3")
        const instances = instanceEnvironmentId =>
            lib.set("moqui.resource.GitCiEnvironment", {gitCiEnvironmentId: ids.environmentId}, {instanceEnvironmentId})
        instances("SDP_INSTANCES")
        const before = {maintainer: notices("SDP_MAINT").length, owner: notices("SDP_OWNER").length}
        toldRequester("SDP_DEV", managedId)
        out.managed = {
            told: {
                maintainer: notices("SDP_MAINT").length - before.maintainer,
                owner: notices("SDP_OWNER").length - before.owner
            },
            maintainer: view("SDP_MAINT", managedId),
            owner: view("SDP_OWNER", managedId),
            byMaintainer: decide("SDP_MAINT", managedId, "refuse"),
            byOwner: decide("SDP_OWNER", managedId, "refuse")
        }
        instances(null)
        return {out, text: JSON.stringify([out.maintainer, out.member, out.byMaintainer, out.environment, out.managed])}
    },
    then({out, text}) {
        // with no group an account with no role here reads none and decides none
        out.noRole.one.reason == "accessDenied"
        out.noRole.list.reason == "accessDenied"
        out.maintainer.deployment.approversChosen == true
        out.maintainer.capabilities.canDecide == false
        out.requester.capabilities.canDecide == false
        out.member.capabilities.canDecide == true
        out.member.capabilities.decides == true
        out.memberList.deploymentList.map(d => d.deploymentId) == [out.row.deploymentId]
        out.memberList.canDeploy == false
        out.notMember.reason == "accessDenied"
        out.byMaintainer.map(answer => answer.reason) == ["accessDenied", "accessDenied"]
        out.byRequester.reason == "accessDenied"
        out.byHeld.map(answer => answer.reason) == ["addressUnconfirmed", "accessDenied"]
        out.deciders == ["SDP_STRANGER"]
        out.waits == "GdpWaitingApproval"
        out.byMember.state == "refused"
        out.row.decidedByUserId == "SDP_STRANGER"
        // only a member of the group who approves for the vault is sent to the lease dialog, and only such a one opens it
        out.lease.member.canApprove == true
        out.lease.member.approvers == ["sdpstranger"]
        out.lease.owner.canApprove == false
        out.lease.owner.approvers == null
        out.lease.byOwner.reason == "accessDenied"
        out.lease.byMember.leaseId == "SDP_LEASE"
        out.lease.openedByOwner.kind == "Conflict"
        out.lease.openedByMember.state == "deploying"
        out.environment.seen.approversChosen == true
        out.environment.seen.approvalKept == true
        out.environment.approvalOff.reason == "accessDenied"
        out.environment.deleted.reason == "accessDenied"
        out.environment.other.environmentId == ids.environmentId
        out.environment.byMember.environmentId == ids.environmentId
        out.environment.after.approvalKept == false
        out.environment.after.approvalRequired == false
        out.managed.told == {maintainer: 0, owner: 1}
        out.managed.maintainer.deployment.approversChosen == true
        out.managed.maintainer.capabilities.canDecide == false
        out.managed.owner.capabilities.canDecide == true
        out.managed.byMaintainer.reason == "accessDenied"
        out.managed.byOwner.state == "refused"
        // which group it is, is told to no one
        !text.includes("SDP_APPROVERS")
        !text.includes("SDP_INSTANCE_APPROVERS")
    }
})

feature("the operator of the site, who has no role here, decides a deployment where no approver group is set, and not where one is", {
    when() {
        // an operator of the sites of the organization that owns this one, by a group of their own
        committed(() => {
            lib.account(SITE, "SDP_OPERATOR")
            lib.make("mantle.party.PartyRelationship", {
                relationshipTypeEnumId: "PrtEmployee",
                fromPartyId: "SDP_OPERATOR",
                fromRoleTypeId: "Employee",
                toPartyId: "ORG_ZIZI_SERVICES",
                toRoleTypeId: "OrgInternal",
                fromDate: ec.user.nowTimestamp - 60000
            })
        })
        group("SDP_OPERATORS", ["SDP_OPERATOR"])
        committed(() =>
            lib.make("moqui.security.UserGroupPermission", {
                userGroupId: "SDP_OPERATORS", userPermissionId: "PUBLIC_SITE_OPERATE", fromDate: ec.user.nowTimestamp - 60000
            })
        )
        const setGroup = approverUserGroupId =>
            lib.set("moqui.resource.GitCiEnvironment", {gitCiEnvironmentId: ids.environmentId}, {approverUserGroupId})
        const {deploymentId} = op("SDP_DEV", "requestDeploy", {environment: "demo", operationId: "sdp-deploy-operator"})
        passed(deploymentId)
        const view = () => op("SDP_OPERATOR", "getDeployment", {deploymentId}).capabilities
        const refuse = () => op("SDP_OPERATOR", "decideDeploy", {deploymentId, decision: "refuse"})
        setGroup("SDP_APPROVERS")
        const chosen = {view: view(), refuse: refuse()}
        setGroup(null)
        return {chosen, view: view(), refuse: refuse(), row: deploymentRow(deploymentId)}
    },
    then({chosen, view, refuse, row}) {
        chosen.view.canDecide == false
        chosen.refuse.reason == "accessDenied"
        view.canDecide == true
        refuse.state == "refused"
        row.decidedByUserId == "SDP_OPERATOR"
    }
})

feature("another repository's deployment and environment are Not Found through this one", {
    when() {
        const other = lib.createRepository(lib.OPERATOR, {
            siteId: SITE,
            groupId: ids.groupId,
            slug: "other",
            visibility: "public"
        }).repositoryId
        const onOther = (username, operation, input) => op(username, operation, {repositoryId: other, ...input})
        const environmentId = onOther("SDP_MAINT", "storeCiEnvironment", {
            name: "elsewhere",
            allowedRefs: "main",
            operationId: "sdp-env-other"
        }).environmentId
        lib.make("moqui.resource.GitDeployment", {
            deploymentId: "SDP_OTHER_DEPLOY",
            repositoryId: other,
            environmentId,
            environmentName: "elsewhere",
            commitId: ids.head,
            refName: "refs/heads/main",
            statusId: "GdpWaitingApproval",
            requestedByUserId: "SDP_DEV",
            createdDate: ec.user.nowTimestamp
        })
        return {
            // the same Maintainer, through the repository the deployment is of: found
            there: onOther("SDP_MAINT", "getDeployment", {deploymentId: "SDP_OTHER_DEPLOY"}),
            decide: op("SDP_MAINT", "decideDeploy", {deploymentId: "SDP_OTHER_DEPLOY", decision: "refuse"}),
            cancel: op("SDP_OWNER", "cancelDeploy", {deploymentId: "SDP_OTHER_DEPLOY"}),
            one: op("SDP_MAINT", "getDeployment", {deploymentId: "SDP_OTHER_DEPLOY"}),
            request: op("SDP_DEV", "requestDeploy", {environmentId, operationId: "sdp-deploy-other"}),
            row: deploymentRow("SDP_OTHER_DEPLOY")
        }
    },
    then({there, decide, cancel, one, request, row}) {
        there.deployment.deploymentId == "SDP_OTHER_DEPLOY"
        there.capabilities.canDecide == true
        decide.kind == "NotFound"
        cancel.kind == "NotFound"
        one.kind == "NotFound"
        request.kind == "NotFound"
        row.statusId == "GdpWaitingApproval"
    }
})

feature("a top-level group's environments are its Owner's, listed by its repositories as theirs to deploy to (DG13)", {
    when() {
        const forGroup = (username, operation, input = {}) => op(username, operation, {repositoryId: null, groupId: ids.groupId, ...input})
        const fields = {
            name: "stage", targetUrl: "https://stage.example.com", requiredPipeline: "deploy", allowedRefs: "main", approvalRequired: "Y"
        }
        const byMaintainer = forGroup("SDP_MAINT", "storeCiEnvironment", {...fields, operationId: "sdp-group-env-0"})
        const stored = forGroup("SDP_OWNER", "storeCiEnvironment", {...fields, operationId: "sdp-group-env-1"})
        const groupList = forGroup("SDP_OWNER", "findCiEnvironments")
        const repositoryList = op("SDP_DEV", "findCiEnvironments")
        // asked by name, the group's is found by its owner; the engine then wants its token, which no vault holds yet
        const asked = op("SDP_DEV", "requestDeploy", {environment: "stage", operationId: "sdp-group-deploy-1"})
        const byId = op("SDP_DEV", "requestDeploy", {environmentId: stored.environmentId, operationId: "sdp-group-deploy-2"})
        // where an operator set an approver group on it, its approval and the environment are not an Owner's outside the
        // group to take away
        group("SDP_STAGE_APPROVERS", [])
        lib.set("moqui.resource.GitCiEnvironment", {gitCiEnvironmentId: stored.environmentId}, {approverUserGroupId: "SDP_STAGE_APPROVERS"})
        const {environmentId} = stored
        const outside = [
            forGroup("SDP_OWNER", "storeCiEnvironment", {environmentId, approvalRequired: "N"}),
            forGroup("SDP_OWNER", "deleteCiEnvironment", {environmentId})
        ]
        group("SDP_STAGE_APPROVERS", ["SDP_OWNER"])
        const byMember = forGroup("SDP_OWNER", "storeCiEnvironment", {environmentId, approvalRequired: "N"})
        const gone = forGroup("SDP_OWNER", "deleteCiEnvironment", {environmentId})
        return {byMaintainer, stored, groupList, repositoryList, asked, byId, outside, byMember, gone}
    },
    then({byMaintainer, stored, groupList, repositoryList, asked, byId, outside, byMember, gone}) {
        byMaintainer.reason == "accessDenied"
        stored.environmentId != null
        groupList.environmentList.map(env => env.name) == ["stage"]
        repositoryList.environmentList.filter(env => env.inherited).map(env => [env.name, env.groupPath]) == [["stage", "sdpgroup"]]
        // the target's address is the group's Owner's and a Maintainer's, not a Developer's
        groupList.environmentList[0].targetUrl == "https://stage.example.com"
        repositoryList.environmentList.find(env => env.inherited).targetUrl == null
        asked.message.includes("no vault holding the target's token")
        byId.message.includes("no vault holding the target's token")
        outside.map(answer => answer.reason) == ["accessDenied", "accessDenied"]
        byMember.environmentId == stored.environmentId
        gone.deleted == true
    }
})
