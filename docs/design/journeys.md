# How I study today: two journey maps

From my walkthrough on 2026-11-29 (step B1). The quotes are my answers as I gave them. Each map ends with what it means for open-academy.

## 1. A university subject, for a CAT or FAT

| Stage | What I do | Tools | What goes wrong |
|---|---|---|---|
| Plan | Open the syllabus and mark the topics | the syllabus PDF | Deciding which topics deserve more time |
| Find | Look each topic up | YouTube, ChatGPT | Videos that are "too shallow", in a language I don't follow (Hindi and English are fine), or "not aligned to my course topics or depth" |
| Learn | Watch, write the points, and solve the problems along with the tutor instead of after the whole video | the video, my notes | |
| Practise | Harder variations of the same problems | "chat gpt mostly and pyq's and professor notes" | Practice comes from three places, and only PYQs and professor notes show the exam's real level |
| Track | Note what's done | "a simple notes app" | |
| Revise | Go over "points + videos related to those and any hint from profs" | notes app, YouTube, what professors said | Points, videos and hints live in different places |

How I decide priority: "how difficult it is", "more chance of coming and pyq frequency" and "how much focus my professor give on it in class". Priority changes how much time a topic gets, never whether it's done: "i didn't skip any topic at all".

The hardest parts: "finding right videos and deciding which topic to give more priority".

What it means for open-academy:
- Picking the video is the core job: deep enough, Hindi or English, and matched to my syllabus's topics and depth.
- Each step needs a priority made from difficulty, PYQ frequency and my professor's emphasis, which only I know, so I mark it. Priority sets time, never skips.
- Practice should be anchored to PYQs and professor notes, which I upload, not only generated.
- Solving along with the tutor is how I learn, so the player should make pausing and working easy.
- Each step keeps my points, its video and the professor's hints together, because that's what I revise from.
- Tracking has to be at least as quick as a notes app.

## 2. Verilog and hardware design

I haven't started: "i never did actually till now". My board (Numato Mimas A7 Mini) and Vivado are already set up and tested on my Linux laptop.

Where I want to end up: "a full industry grade asics, gpus, out of order multicore multi threading cpu that can run real c, sota ai accelerators".

| Stage | What it takes | Where it can go wrong |
|---|---|---|
| Start | The first Verilog module, simulated, then on the board | Board and tool details that tutorials get wrong for my board (the UART is the on-board FT2232H, not an adapter) |
| Build up | Counters, state machines, a UART, small projects | Videos that stop where the board starts |
| Grow | A pipelined RISC-V CPU that runs C, then caches, out-of-order execution, multicore and multithreading | Each stage needs the last one solid |
| Specialise | GPUs, AI accelerators, the ASIC flow (synthesis, timing, layout) | Material gets scarce and advanced; real projects matter more than videos |

What it means for open-academy:
- A first-time journey needs more hand-holding at the start: tools, first build, first program on the board.
- My setup (board, pins, tools) has to win over tutorials, as it does now in the setup field.
- The goal is a path of many courses, each building on the last, not one course. That's a feature the plan doesn't have yet.

## Pains, ranked by me

1. Finding the right video: deep enough, Hindi or English, matching my syllabus's topics and depth.
2. Verilog: no guided way to start from zero on my own board.
3. Deciding which topics deserve more time.
4. Verilog: the real goal needs a long path of courses, not one course.
5. Practice at the exam's real level is spread over ChatGPT, PYQs and professor notes.
6. Notes, videos and professors' hints for revision live in different places.
