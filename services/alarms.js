// services/alarms.js

const opcua = require("./opcua");
const database = require("./database");
const robotManager = require("./robotManager");
const logger = require("./logger");
const fs = require("fs");
const path = require("path");

let ALARM_NODE = "ns=2;s=Alarm";
try {
    const nodeConfig = JSON.parse(
        fs.readFileSync(path.join(__dirname, "../config/nodes.json"), "utf8")
    );
    if (nodeConfig?.robot?.alarm) {
        ALARM_NODE = nodeConfig.robot.alarm;
    }
} catch (err) {
    logger.warn("Could not read alarm node from config/nodes.json, using default ns=2;s=Alarm");
}

/**
 * Parse an alarm string into structured { description, raw, timestamp, status }.
 * FANUC NanoUaServer exposes active alarms in ns=2;s=Alarm as an array of strings
 * formatted as "[CODE] Description" (e.g. "SRVO-002 Teach pendant E-stop").
 * Code and Severity are not exposed as separate OPC UA variables or attributes.
 */
function parseAlarmEntry(entry, timestamp) {
    if (!entry) return null;
    let raw = String(entry).trim();
    // Strip raw array brackets or quote wrappers
    raw = raw.replace(/^\["|"\]$/g, '').replace(/^\[|\]$/g, '').replace(/^"|"$/g, '').trim();

    if (!raw || 
        raw.toLowerCase() === "null" || 
        raw.toLowerCase() === "undefined" || 
        raw === "[]" ||
        raw.toLowerCase() === "no alarm" ||
        raw.toLowerCase() === "not exposed" ||
        raw.toLowerCase() === "alarm data unavailable" ||
        raw.toLowerCase() === "none") {
        return null;
    }

    return {
        description: raw,
        raw,
        timestamp: timestamp || new Date().toISOString(),
        status: "Active"
    };
}

/**
 * Clean and normalize raw OPC UA alarm variants into structured alarm objects.
 * Strictly ignores nulls, empty entries, and pseudo-null representations.
 */
function normalizeAlarms(value, timestamp) {
    if (value === null || value === undefined) {
        return [];
    }

    const items = [];

    if (Array.isArray(value) || ArrayBuffer.isView(value)) {
        Array.from(value)
            .flat(Infinity)
            .forEach(item => {
                const parsed = parseAlarmEntry(item, timestamp);
                if (parsed) items.push(parsed);
            });
    } else if (typeof value === "object") {
        if (value.text !== undefined) {
            const parsed = parseAlarmEntry(value.text, timestamp);
            if (parsed) items.push(parsed);
        } else if (value.value !== undefined) {
            return normalizeAlarms(value.value, timestamp);
        }
    } else {
        const parsed = parseAlarmEntry(value, timestamp);
        if (parsed) items.push(parsed);
    }

    return items;
}

/**
 * Get Current Active Alarms and SQLite-Persisted Alarm History with State Transition Sync.
 */
async function getAlarms(robotId, options = {}) {
    const limit = typeof options === "number" ? options : (options.limit || 500);
    const search = options.search || "";
    const status = options.status || "";

    const robot = robotManager.getRobotInternal(robotId);
    const robotName = robot?.name || robotId || "FANUC Robot";
    const robotIp = robot?.ip || "";

    try {
        if (!opcua.isConnected(robotId)) {
            const history = database.getAlarmHistory({ robotId, limit, search, status });
            return {
                success: false,
                connected: false,
                robotId,
                robotName,
                activeCount: 0,
                activeAlarms: [],
                alarmDataAvailable: false,
                current: null,
                history,
                message: `Robot ${robotId} is not connected`
            };
        }

        const result = await opcua.readNode(robotId, ALARM_NODE);

        if (!result || !result.success) {
            const history = database.getAlarmHistory({ robotId, limit, search, status });
            return {
                success: false,
                connected: true,
                robotId,
                robotName,
                activeCount: 0,
                activeAlarms: [],
                alarmDataAvailable: false,
                current: null,
                history,
                error: result?.error || "Failed to read alarm node"
            };
        }

        const alarmTimestamp = result.sourceTimestamp || result.serverTimestamp || new Date().toISOString();
        const tsString = typeof alarmTimestamp === "string" ? alarmTimestamp : alarmTimestamp.toISOString();

        const activeAlarms = normalizeAlarms(result.value, tsString);
        const hasActiveAlarms = activeAlarms.length > 0;

        // Sync active state transitions into SQLite:
        // - Inserts new real alarms as 'Active'
        // - Updates 'last_seen' for ongoing alarms
        // - Marks removed alarms as 'Resolved' with 'resolved_at'
        database.syncAlarmState(robotId, robotName, robotIp, activeAlarms, tsString);

        const history = database.getAlarmHistory({ robotId, limit, search, status });

        return {
            success: true,
            connected: true,
            robotId,
            robotName,
            robotIp,
            nodeId: ALARM_NODE,
            statusCode: result.statusCode || "Good (0x00000000)",
            activeCount: activeAlarms.length,
            activeAlarms,
            alarmDataAvailable: hasActiveAlarms,
            current: hasActiveAlarms ? {
                description: activeAlarms.map(a => a.description).join("\n"),
                timestamp: tsString,
                status: "Active"
            } : null,
            message: hasActiveAlarms ? undefined : "Alarm data is not available from the current FANUC OPC UA server.",
            history
        };
    } catch (err) {
        logger.error(`Alarm service error: ${err.message}`, { robotId, module: "Alarms" });
        const history = database.getAlarmHistory({ robotId, limit, search, status });
        return {
            success: false,
            connected: true,
            robotId,
            robotName,
            activeCount: 0,
            activeAlarms: [],
            alarmDataAvailable: false,
            current: null,
            history,
            error: err.message
        };
    }
}

/**
 * Clear stored alarm history in SQLite.
 */
function clearHistory(robotId = "all") {
    return database.clearAlarmHistory(robotId);
}

module.exports = {
    getAlarms,
    normalizeAlarms,
    parseAlarmEntry,
    clearHistory,
    database
};