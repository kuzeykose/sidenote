pub trait Area {
    fn area(&self) -> f64;
}

pub struct Rect {
    pub w: f64,
    pub h: f64,
}

impl Area for Rect {
    fn area(&self) -> f64 {
        self.w * self.h
    }
}

pub fn largest(shapes: &[Rect]) -> Option<&Rect> {
    shapes.iter().max_by(|a, b| a.area().total_cmp(&b.area()))
}
