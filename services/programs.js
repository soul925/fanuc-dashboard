// services/programs.js

const opcua = require("./opcua");
const logger = require("./logger");
const robotManager = require("./robotManager");

// Verified FANUC OPC UA NodeIds
const PROGRAM_NODE = "ns=3;i=40016";     // TaskProgramName (DataType: String 12)
const OVERRIDE_NODE = "ns=3;i=30003";    // SpeedOverride (DataType: Double 11) - fallback ns=2;s=ProgramSpeed
const OVERRIDE_FALLBACK = "ns=2;s=ProgramSpeed";
const MODE_NODE = "ns=2;s=ModeState";     // ModeState (DataType: String 12: "Auto", "T1", "T2")

/**
 * Get comprehensive Program & Operating Telemetry for a robot using verified OPC UA nodes.
 * Strictly uses real controller data without inventing unexposed values.
 */
exports.getProgram = async (robotId) => {
    const isConnected = opcua.isConnected(robotId);

    if (!isConnected) {
        return {
            success: false,
            connected: false,
            robotId,
            program: null,
            currentProgram: null,
            programNodeId: PROGRAM_NODE,
            override: null,
            overrideFormatted: "--",
            overrideNodeId: OVERRIDE_NODE,
            mode: "Disconnected",
            modeNodeId: MODE_NODE,
            statusCode: "BadSessionClosed",
            status: "Disconnected",
            message: `Robot ${robotId} is not connected`
        };
    }

    try {
        // Read verified nodes in parallel from robot session
        const [progRes, overrideRes, modeRes] = await Promise.all([
            opcua.readNode(robotId, PROGRAM_NODE),
            opcua.readNode(robotId, OVERRIDE_NODE),
            opcua.readNode(robotId, MODE_NODE)
        ]);

        // 1. Current Program (ns=3;i=40016)
        let programVal = null;
        if (progRes.success && progRes.value !== null && progRes.value !== undefined) {
            programVal = String(progRes.value).trim() || "No Program Loaded";
        } else if (!progRes.success) {
            programVal = progRes.statusCode?.includes("BadNodeIdUnknown") ? "Not Exposed" : "Communication Error";
        }

        // 2. Override (ns=3;i=30003 / fallback ns=2;s=ProgramSpeed)
        let overrideVal = null;
        let activeOverrideNode = OVERRIDE_NODE;
        let overrideStatus = overrideRes.statusCode;

        if (overrideRes.success && overrideRes.value !== null && overrideRes.value !== undefined) {
            overrideVal = Math.round(Number(overrideRes.value));
        } else {
            // Try fallback node ns=2;s=ProgramSpeed
            const fallbackRes = await opcua.readNode(robotId, OVERRIDE_FALLBACK);
            if (fallbackRes.success && fallbackRes.value !== null && fallbackRes.value !== undefined) {
                overrideVal = Math.round(Number(fallbackRes.value));
                activeOverrideNode = OVERRIDE_FALLBACK;
                overrideStatus = fallbackRes.statusCode;
            }
        }

        // 3. Operating Mode: T1 / T2 / AUTO (ns=2;s=ModeState)
        let modeVal = "--";
        if (modeRes.success && modeRes.value !== null && modeRes.value !== undefined) {
            const rawMode = String(modeRes.value).trim().toUpperCase();
            if (rawMode.includes("AUTO")) {
                modeVal = "AUTO";
            } else if (rawMode.includes("T1")) {
                modeVal = "T1";
            } else if (rawMode.includes("T2")) {
                modeVal = "T2";
            } else {
                modeVal = String(modeRes.value).trim();
            }
        }

        const responsePayload = {
            success: progRes.success || modeRes.success || overrideRes.success,
            connected: true,
            robotId,
            // 1. Program
            program: programVal,
            currentProgram: programVal,
            programNodeId: PROGRAM_NODE,
            programStatusCode: progRes.statusCode || "Unknown",
            // 2. Override
            override: overrideVal,
            overrideFormatted: overrideVal !== null ? `${overrideVal}%` : "--",
            overrideNodeId: activeOverrideNode,
            overrideStatusCode: overrideStatus || "Unknown",
            // 3. Operating Mode
            mode: modeVal,
            modeNodeId: MODE_NODE,
            modeStatusCode: modeRes.statusCode || "Unknown",
            timestamp: progRes.sourceTimestamp || progRes.serverTimestamp || new Date().toISOString()
        };

        logger.info(`[ProgramMonitor] ${robotId} -> Program: ${programVal}, Mode: ${modeVal}, Override: ${overrideVal}%`, {
            robotId,
            module: "ProgramMonitor"
        });

        return responsePayload;
    } catch (err) {
        return {
            success: false,
            connected: true,
            robotId,
            program: "Communication Error",
            currentProgram: "Communication Error",
            override: null,
            overrideFormatted: "--",
            mode: "Error",
            error: err.message
        };
    }
};

/**
 * Get multi-robot program and operating status for all configured robots.
 */
exports.getAllRobotsProgramStatus = async () => {
    const robots = robotManager.getRobots();
    const results = await Promise.all(
        robots.map(r => exports.getProgram(r.id))
    );
    return results;
};