use super::*;
use std::collections::VecDeque;

struct Peer {
    generation: u64,
    now: u64,
    limit: usize,
    secure: bool,
    security: Vec<u8>,
    alt: Option<Vec<u8>>,
    subscribed: usize,
    closed: Vec<u64>,
    sent: Vec<Vec<u8>>,
    incoming: VecDeque<Vec<u8>>,
    lose_link: bool,
    late: bool,
}
impl Default for Peer {
    fn default() -> Self {
        Self {
            generation: 7,
            now: 0,
            limit: 20,
            secure: true,
            security: vec![1, 1, 16, 0],
            alt: None,
            subscribed: 0,
            closed: vec![],
            sent: vec![],
            incoming: VecDeque::new(),
            lose_link: false,
            late: false,
        }
    }
}
impl Gatt for Peer {
    fn generation(&self) -> u64 {
        self.generation
    }
    fn now_ms(&self) -> u64 {
        self.now
    }
    fn check_link(&mut self, g: u64) -> Result<(), DeviceSdkError> {
        if self.secure && g == self.generation {
            Ok(())
        } else {
            Err(invalid())
        }
    }
    fn value_limit(&self) -> usize {
        self.limit
    }
    fn read(&mut self, field: Field, _: u64) -> Result<Option<Vec<u8>>, DeviceSdkError> {
        Ok(match field {
            Field::Security => Some(self.security.clone()),
            Field::Serial => Some(b"SN".to_vec()),
            Field::VendorSerial => self.alt.clone(),
            Field::Pairing => Some(vec![0]),
            Field::Discovery => Some(vec![1, 0, 0, 0, 3, 0]),
        })
    }
    fn subscribe(&mut self, _: u64) -> Result<(), DeviceSdkError> {
        self.subscribed += 1;
        Ok(())
    }
    fn write(&mut self, v: &[u8], _: u64) -> Result<(), DeviceSdkError> {
        assert_eq!(self.subscribed, 1);
        self.sent.push(v.to_vec());
        Ok(())
    }
    fn indicate(&mut self, deadline: u64) -> Result<Vec<u8>, DeviceSdkError> {
        if self.lose_link {
            self.generation += 1
        }
        if self.late {
            self.now = deadline
        }
        self.incoming.pop_front().ok_or_else(invalid)
    }
    fn disconnect(&mut self, g: u64) {
        self.closed.push(g)
    }
    fn fill_random(&mut self, _: &mut [u8]) -> Result<(), DeviceSdkError> {
        unreachable!()
    }
    fn show_presses(&mut self, _: [bool; 4], _: u64) -> Result<(), DeviceSdkError> {
        unreachable!()
    }
    fn wait_until(&mut self, _: u64) -> Result<(), DeviceSdkError> {
        unreachable!()
    }
}
fn port() -> LocalTransport<Peer> {
    LocalTransport::new(Peer::default())
}
#[test]
fn minimum_mtu_serializes_each_fragment_and_reassembles_indications() {
    let mut t = port();
    assert_eq!(t.discover(7, 100).unwrap().serial, "SN");
    t.gatt.incoming.extend([
        vec![0, 0, 3, 0, 2],
        vec![1, 0, 3, 0, 0, 4],
        vec![0, 0, 2, 0, 5, 17],
    ]);
    assert_eq!(t.exchange(7, 100, &[3; 17], 82).unwrap(), [2, 0, 4]);
    assert_eq!(
        t.gatt.sent,
        [
            [vec![0, 0, 17, 0], vec![3; 16]].concat(),
            vec![16, 0, 17, 0, 3]
        ]
    );
    assert_eq!(t.exchange(7, 100, &[5], 78).unwrap(), [5, 17]);
    assert_eq!(t.gatt.sent[2], [0, 0, 1, 0, 5]);
    assert_eq!(t.gatt.subscribed, 1);
}
#[test]
fn malformed_or_missing_fragment_permanently_retires_this_link() {
    for parts in [
        vec![],
        vec![vec![0; 4]],
        vec![vec![0, 0, 0, 0, 1]],
        vec![vec![0, 0, 1, 0, 1, 2]],
        vec![vec![0, 0, 3, 0, 1]],
        vec![vec![1, 0, 1, 0, 1]],
        vec![vec![0, 0, 2, 0, 1], vec![0, 0, 2, 0, 1]],
        vec![vec![0, 0, 2, 0, 1], vec![1, 0, 3, 0, 1, 2]],
        vec![vec![0, 0, 4, 0, 1], vec![2, 0, 4, 0, 1, 2]],
        vec![vec![0, 0, 5, 0, 1, 2, 3, 4, 5]],
        vec![vec![0; 21]],
    ] {
        let mut t = port();
        t.gatt.incoming.extend(parts);
        assert!(t.exchange(7, 100, &[2], 4).is_err());
        assert!(t.exchange(7, 100, &[2], 4).is_err());
        assert_eq!(t.gatt.closed, [7]);
        assert_eq!(t.gatt.sent.len(), 1);
    }
}
#[test]
fn serial_conflict_or_bad_security_stops_discovery() {
    for i in 0..3 {
        let mut t = port();
        match i {
            0 => t.gatt.alt = Some(b"other".to_vec()),
            1 => t.gatt.secure = false,
            _ => t.gatt.security[2] = 12,
        }
        assert!(t.discover(7, 100).is_err());
        assert!(t.gatt.sent.is_empty());
    }
}
#[test]
fn stale_and_late_callbacks_cannot_complete_a_request() {
    for i in 0..2 {
        let mut t = port();
        t.gatt.lose_link = i == 0;
        t.gatt.late = i == 1;
        t.gatt.incoming.push_back(vec![0, 0, 2, 0, 2, 0]);
        assert!(t.exchange(7, 60_000, &[2], 2).is_err());
        assert_eq!(t.gatt.closed, [7]);
    }
}
#[test]
fn att_cap_and_full_chain_boundary() {
    let mut t = port();
    t.gatt.limit = 4096;
    let data = vec![8; 8194];
    for (i, p) in data.chunks(508).enumerate() {
        let mut v = ((508 * i) as u16).to_le_bytes().to_vec();
        v.extend(8194u16.to_le_bytes());
        v.extend(p);
        t.gatt.incoming.push_back(v);
    }
    assert_eq!(t.exchange(7, 100, &[1; 4126], 8194).unwrap(), data);
    assert_eq!(t.gatt.sent[0].len(), 512);
}
