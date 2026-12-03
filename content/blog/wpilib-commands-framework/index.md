+++
title = 'WPILib Commands Framework'
date = '2026-11-30T00:00:00-05:00'
tags = ['Robotics']
summary = 'State machines all the way down.'
+++

![Robot running the WPILib commands framework](robot.jpg)

## About Robot Control

## Brief WPILib History Lesson

In broad strokes, the purpose of robot programming frameworks is to protect programmers from unintentionally sending conflicting instructions to hardware.

The point of Command and Mechanism/Subsystem is to guarantee that only one Command is executing on a Mechanism at a time.
It’s a hardware locking strategy that prevents competing logic from telling hardware to do multiple things at a time.
V2 and V3 accomplish the same thing in basically identical ways.

Teams originally wrote state machines in each subsystem’s periodic.
The state machine could only be in one state at a given time, so you would write your “execution” logic in the state handler, and have separate functionality for transitions between states.
Sound familiar?

Then, WPILib codified that into the first revision of the Command framework.
It used classes and was a pain to write (circa 2022).

The second revision introduced Fluent Commands, providing the `FunctionalCommand` class, more command decorators, and named builders for commands and compositions.
`FunctionalCommand` binds anonymous functions to each stage in the command lifecycle, enabling authoring commands without extending the `Command` class.
Decorators, like `andThen`, `until`, and `withTimeout`, construct command compositions to perform tasks not easily expressed by a single command.
Named builders, such as `run`, `runOnce`, and `startEnd`, simplify command construction by implicitly requiring the current subsystem.

However, some people decided to create state machines and use the Command framework.
With this approach, there was confusion (both from code authors and potentially the robot) about what was responsible for setting hardware outputs; was it the state machine in periodic, or the “state machine” of the Command framework?

Hence, V3 took away periodic functions and made it very hard to do things two ways.
To allow people to still write state machines, they introduced the state machine sub-framework that is built on top of the new Command framework.

*To prevent people from “unintentionally” writing state machines inside of state machines, they restricted periodic to only code explicitly called from the main periodic.
The main periodic is intended to call the Scheduler, which runs the Command state machines.

“Unintentionally” is on the “inside of” rather that “writing state machines.” Most people writing state machines are unaware that the Command architecture is itself a state machine, which can do everything you  would want to do.

## Command Schedulers and Execution

In brief, both the V2 and the V3 command scheduler manage a queue of commands to run during each call to its `run` method.
Triggers add commands to the queue, and subsystems add default commands they lack a queued command.
The scheduler removes queued commands when they finish or when other commands interrupt them.
The scheduler then runs the remaining queued commands.

In V2, each stage in a command's lifecycle has an explicit corresponding method.
When the scheduler first queues a command, it calls the `initialize` method of the queued command.
Then, the scheduler checks if it can dequeue any queued commands by calling the command's `isFinished` method.
The scheduler also dequeues all commands interrupted by another command queued on the same subsystem.
The scheduler calls each dequeued command's `end` method.
Finally, the scheduler calls the `execute` method of all queued commands.

The lifecycle methods act like event handlers for a state machine.
`initialize` and `end` handle transitions into or out of a state, and `execute` runs for the active state.

In V3, the `Command` interface wraps a single function, called the command body, that consumes a coroutine.
Inside the command body, you write imperative code using standard Java syntax.
The scheduler always attempts to run the command body in full, until the command body returns or calls the `yield` method of the coroutine.
Yielding pauses the command's execution, allowing the scheduler to execute the next queued command, and marks the location inside the command where the scheduler can continue executing from.

The ability to yield permits command bodies with while-loops that yield until some condition becomes true.
Without the ability to yield, these loops would busy-wait and block the scheduler from executing the next command.

### Translating V2 Commands To V3 Command Bodies

The V3 command body can implicitly capture the explicit lifecycle methods of the V2 command.
The `initialize` code must appear first in the command body, since it runs when the scheduler first queues the command.
Then, a while-loop contains the `execute` code, with the negation of `isFinished` as the while-loop's condition.
The while-loop must also yield to avoid blocking the scheduler.
Finally, any cleanup code from `end` appears after the while-loop.
For any interrupt-specific code, V3 has an `onCancel` method that attaches a separate cancellation handler.
As code:

```java
coro -> {
  initialize();
  while (!isFinished()) {
    execute();
    coro.yield();
  }
  end();
}
```

### Advanced V3 Command Bodies

V3 command bodies can express common V2 command compositions such as sequences and parallelism.
For sequential commands, place each command's body in execution order within the same command body.
For example, a command sequence that starts a flywheel, then delays starting a kicker until the flywheel reaches a speed:

```java
// V2
runOnce(flywheel::on)
	.andThen(Commands.waitUntil(flywheel::upToSpeed))
	.andThen(runOnce(feeder::on))

// V3; using explicit while-loops
coro -> {
	flywheel.on();
	while (!flywheel.upToSpeed()) {
		coro.yield();
	}

	feeder.on();
	while (true) {
		coro.yield();
	}
}

// V3; using coroutine helpers
coro -> {
	flywheel.on();
	// Replaces explicit while-loop
	coro.waitUntil(flywheel::upToSpeed);

	feeder.on();
	// Replaces explicit while-true-loop
	coro.park();
}
```

A common refactor, both in V2 and V3, breaks the command into reusable sub-commands.
V3 permits running sub-commands within the command body using the coroutine's await method.
Awaiting a command schedules the command and yields until the scheduler dequeues the sub-command.
This pattern enables mixing imperative and command-based execution models.

```java
// V2
Command spinFlywheel() {
	return runOnce(flywheel::on)
		.andThen(Commands.waitUntil(flywheel::upToSpeed));
}

Command feed() {
	return runOnce(feeder::on);
}

Command shoot() {
	return spinFlywheel().andThen(feed());
}

// V3
Command spinFlywheel() {
	return run(coro -> {
		flywheel.on();
		coro.waitUntil(flywheel::upToSpeed);
	}).named("spinFlywheel");
}

Command feed() {
	return run(coro -> {
		feeder.on();
		coro.park();
	}).named("feed");
}

Command shoot() {
	return Command.noRequirements(coro -> {
		coro.await(spinFlywheel());
		coro.await(feed()):
	}).named("shoot");
}
```

The composition uses `noRequirements` because awaiting a command only requires the queued command.
Compositions requiring different subsystems should always use `noRequirements` so default commands can run.
Here, it makes no difference, because the sub-commands all require the current subsystem, since `run` implicitly requires it.

## Triggers

It might be worth mentioning that when you bind a command with controller.a().whileTrue(cmd), you are effectively asking “Hey controller, tell the Scheduler that it needs to queue the Command cmd when the A button is pressed, and cancel it when it isn’t pressed anymore.” If you dig into that code, you’ll find that each CommandXboxController button is a Trigger, which holds a reference to the Scheduler, which allows it to set up the “run this command when this event (boolean becomes true/false) happens.” After the initial setup, the Scheduler handles polling that boolean, which tells the SystemCore to read what buttons are currently pressed by going over the network.
Controllers are actually relatively dumb gateways for reading buttons, and the Scheduler and Trigger classes do all of the heavy lifting.
You can also set up Triggers outside of CommandXboxController, which is where the priority system becomes useful. (edited)

Then, back to your original question about periodic: I believe that the code we write should primarily be in OpModes and use the primary robotPeriodic for functionality needs to happen no matter what state the robot is in.
Probably things like reading sensors, logging, etc.
We should make that functionality available through public void functions on the Mechanisms *or* have one class dedicated to calling out to the Mechanisms and accumulating all of the sensor readings into one class.

So v3 kinda gets rid of potential logic errors that could result from bad code?

I would say so, because it makes it very difficult to say “oh let’s just run the motor in Subsystem.periodic and tell it to do two things.”
