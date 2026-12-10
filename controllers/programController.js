// controllers/programController.js

const programService = require("../services/programs");

exports.getProgram = async (req, res) => {
    try {
        const { robotId } = req.params;

        if (!robotId || typeof robotId !== "string" || !robotId.trim()) {
            return res.status(400).json({
                success: false,
                message: "Valid robotId parameter is required"
            });
        }

        const data = await programService.getProgram(robotId.trim());

        res.json({
            success: data.success,
            ...data,
            // Nested wrappers for complete backward compatibility
            program: {
                currentProgram: data.currentProgram || data.program,
                override: data.override,
                mode: data.mode,
                nodeId: data.programNodeId,
                statusCode: data.programStatusCode
            },
            data: {
                currentProgram: data.currentProgram || data.program,
                override: data.override,
                mode: data.mode,
                nodeId: data.programNodeId,
                statusCode: data.programStatusCode
            }
        });
    } catch (err) {
        res.status(500).json({
            success: false,
            message: err.message
        });
    }
};

exports.getAllPrograms = async (req, res) => {
    try {
        const data = await programService.getAllRobotsProgramStatus();
        res.json({
            success: true,
            count: data.length,
            robots: data
        });
    } catch (err) {
        res.status(500).json({
            success: false,
            message: err.message
        });
    }
};