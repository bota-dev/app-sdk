use bota_device_sdk_core::workflow::reset::{
    CloudCommand, FactoryReset, Online, OnlineClaim, ResetProgress,
};

fn online(capability: &[u8]) -> Online<'_> {
    Online {
        capability,
        stream_id: 1,
        mtu: 247,
        host_limit: 244,
    }
}

#[test]
fn confirmed_claim_and_receipt_only_recovery_are_disjoint() {
    let claim = || OnlineClaim {
        command_id: "cmd_a",
        session_id: &[7; 16],
    };
    for state in 0..=4 {
        let bytes = [1, state, 244, 0];
        let start = online(&bytes).factory_reset(claim());
        let recovery = online(&bytes).recover_factory_reset();
        assert_eq!(start.is_ok(), state == 0);
        assert_eq!(recovery.is_ok(), state == 3);
        for (outcome, mode, length) in [(start, 1, 60), (recovery, 2, 12)] {
            if let Ok(progress) = outcome {
                assert!(!progress.is_erased());
                let (mut stream, open) = progress.into_relay().unwrap();
                assert_eq!((open[9], open.len()), (mode, length));
                // Even a clean transport shutdown is not cloud confirmation.
                assert!(stream.close(0).is_ok());
            }
        }
    }
}

#[test]
fn only_the_original_authenticated_cloud_result_confirms_erasure() {
    let original = CloudCommand {
        device_id: "dev_a",
        command_id: "cmd_a",
        binding_generation: 7,
    };
    for (command, action, status) in [
        (
            CloudCommand {
                device_id: "dev_b",
                ..original
            },
            "factory_reset",
            "executed",
        ),
        (
            CloudCommand {
                command_id: "cmd_b",
                ..original
            },
            "factory_reset",
            "executed",
        ),
        (
            CloudCommand {
                binding_generation: 8,
                ..original
            },
            "factory_reset",
            "executed",
        ),
        (original, "unbind_device", "executed"),
        (original, "factory_reset", "failed"),
        (original, "factory_reset", "cancelled"),
        (original, "factory_reset", "expired"),
        (original, "factory_reset", "unknown"),
        (original, "factory_reset", ""),
    ] {
        assert!(original.reconcile(command, action, status).is_err());
    }
    for invalid in [
        CloudCommand {
            device_id: "",
            ..original
        },
        CloudCommand {
            command_id: "not-a-command",
            ..original
        },
        CloudCommand {
            binding_generation: 0,
            ..original
        },
    ] {
        assert!(
            invalid
                .reconcile(invalid, "factory_reset", "executed")
                .is_err()
        );
    }
    for status in ["pending", "delivered"] {
        assert!(matches!(
            original
                .reconcile(original, "factory_reset", status)
                .unwrap(),
            ResetProgress::AwaitingConfirmation
        ));
    }
    assert!(
        original
            .reconcile(original, "factory_reset", "executed")
            .unwrap()
            .is_erased()
    );
}
